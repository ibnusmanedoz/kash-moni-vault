// SECURITY-REVIEW: shared Bitcoin + Dash adapter. Several receive addresses per wallet (BIP44/84 index),
// change returns to index 0. Each input is signed with the key of the address that owns it.
import * as btc from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { deriveSecp256k1, forEachChildKey } from '../core/keys';
import { fromHex, toHex, wipe } from '../core/bytes';
import { net, PATHS } from '../core/networks';
import type { ChainAdapter, NetworkMode, Prepared, SendDraft, SourceAddress } from '../core/types';
import { getJson, getText } from './http';
import { decimalToUnits, mergeHistory, utxoHistoryItem, type UtxoTxView } from './history';

export const DUST = 546n;

type BtcNet = typeof btc.NETWORK;

export const DASH_MAINNET: BtcNet = { bech32: 'dash-has-no-bech32', pubKeyHash: 0x4c, scriptHash: 0x10, wif: 0xcc };
export const DASH_TESTNET: BtcNet = { bech32: 'dash-has-no-bech32', pubKeyHash: 0x8c, scriptHash: 0x13, wif: 0xef };

export interface UtxoSpec {
  chain: 'btc' | 'dash';
  network: BtcNet;
  label: string;
  symbol: string;
  path: (index: number) => string;
  parentPath: string;
  addressOf: (pub: Uint8Array) => string;
  /** Dash (legacy P2PKH) needs the full previous transaction per input. */
  legacy: boolean;
  api: {
    balance(address: string): Promise<bigint>;
    hasHistory(address: string): Promise<boolean>;
    utxos(address: string): Promise<{ txid: string; vout: number; value: bigint; confirmed: boolean }[]>;
    rawTx(txid: string): Promise<string>;
    feeRate(level: SendDraft['feeLevel']): Promise<number>;
    broadcast(hex: string): Promise<string>;
    history(address: string): Promise<UtxoTxView[]>;
  };
  explorerTx: (h: string) => string;
  explorerAddress: (a: string) => string;
}

interface Unsigned {
  psbt: Uint8Array;
  /** output script hex -> receive index, for every input we spend */
  scripts: Record<string, number>;
  from: string;
}

/** Reads recipient, amount and fee back from the built transaction. */
export function describeUtxoTx(tx: btc.Transaction, network: BtcNet, own: string[]): { to: string; amount: bigint; fee: bigint; outputs: number } {
  const others: { to: string; amount: bigint }[] = [];
  for (let i = 0; i < tx.outputsLength; i++) {
    const o = tx.getOutput(i);
    const addr = btc.Address(network).encode(btc.OutScript.decode(o.script!));
    if (!own.includes(addr)) others.push({ to: addr, amount: o.amount! });
  }
  if (others.length !== 1) throw new Error('Unexpected outputs in transaction');
  return { ...others[0], fee: tx.fee, outputs: tx.outputsLength };
}

function prevOutScript(prev: unknown, vout: number): Uint8Array {
  const parsed = prev instanceof Uint8Array ? btc.RawTx.decode(prev) : (prev as { outputs: { script: Uint8Array }[] });
  const out = parsed.outputs[vout];
  if (!out) throw new Error('Previous output missing');
  return out.script;
}

export function utxoAdapter(spec: UtxoSpec): ChainAdapter {
  const scriptOf = (address: string) => toHex(btc.OutScript.encode(btc.Address(spec.network).decode(address)));

  return {
    chain: spec.chain,
    multiAddress: true,
    deriveAddress(seed, index = 0) {
      const priv = deriveSecp256k1(seed, spec.path(index));
      try {
        return spec.addressOf(secp256k1.getPublicKey(priv, true));
      } finally {
        wipe(priv);
      }
    },
    deriveAddresses(seed, indexes) {
      const out: string[] = [];
      forEachChildKey(seed, spec.parentPath, indexes, (_i, priv) => out.push(spec.addressOf(secp256k1.getPublicKey(priv, true))));
      return out;
    },
    validateAddress(address) {
      try {
        btc.Address(spec.network).decode(address.trim());
        return true;
      } catch {
        return false;
      }
    },
    getBalance: (_coin, address) => spec.api.balance(address),
    hasHistory: (address) => spec.api.hasHistory(address),
    async getHistory(_coin, addresses) {
      const own = new Set(addresses);
      const lists = await Promise.all(addresses.map((a) => spec.api.history(a)));
      return mergeHistory(lists.map((l) => l.map((tx) => utxoHistoryItem(tx, own))));
    },
    async prepare(draft: SendDraft): Promise<Prepared> {
      if (!draft.max && draft.amount < DUST) throw new Error(`Amount is below the ${spec.symbol} dust limit (546 units)`);
      const sources: SourceAddress[] = draft.sources.length ? draft.sources : [{ index: 0, address: draft.from }];
      const [lists, rate] = await Promise.all([Promise.all(sources.map((s) => spec.api.utxos(s.address))), spec.api.feeRate(draft.feeLevel)]);
      const scripts: Record<string, number> = {};
      const inputs: any[] = [];
      let unconfirmed = false;
      for (let n = 0; n < sources.length; n++) {
        const script = scriptOf(sources[n].address);
        scripts[script] = sources[n].index;
        for (const u of lists[n]) {
          if (!u.confirmed) unconfirmed = true;
          const base = { txid: fromHex(u.txid), index: u.vout };
          inputs.push(
            spec.legacy
              ? { ...base, nonWitnessUtxo: fromHex(await spec.api.rawTx(u.txid)) } // amounts verified against the txid
              : { ...base, witnessUtxo: { script: fromHex(script), amount: u.value } },
          );
        }
      }
      if (!inputs.length) throw new Error(`No ${spec.symbol} to send`);
      const opts = { feePerByte: BigInt(Math.max(1, Math.ceil(rate))), bip69: true, createTx: true, network: spec.network, dust: DUST };
      // Max: spend every coin into a single output to the recipient; the fee comes out of it.
      const sel = draft.max
        ? btc.selectUTXO(inputs, [], 'all', { ...opts, changeAddress: draft.to.trim() })
        : btc.selectUTXO(inputs, [{ address: draft.to.trim(), amount: draft.amount }], 'default', { ...opts, changeAddress: draft.from });
      if (!sel || !sel.tx) throw new Error(draft.max ? `Not enough ${spec.symbol} to cover the network fee` : `Not enough ${spec.symbol} for amount plus network fee`);
      const shown = describeUtxoTx(sel.tx, spec.network, sources.map((s) => s.address));
      const notes = [`Fee rate about ${Math.ceil(rate)} per byte.`];
      if (draft.max) notes.push(`Sends all your ${spec.symbol} from every address; the network fee is taken out of the amount.`);
      if (shown.outputs > 1) notes.push(`Change returns to your main ${spec.symbol} address (#0).`);
      if (sel.tx.inputsLength > 1) notes.push(`Spends ${sel.tx.inputsLength} coins from your addresses.`);
      if (unconfirmed) notes.push('Some of your coins are still unconfirmed.');
      return {
        preview: {
          network: spec.label,
          to: shown.to,
          amount: shown.amount,
          amountSymbol: draft.coin.symbol,
          amountDecimals: 8,
          fee: shown.fee,
          feeSymbol: spec.symbol,
          feeDecimals: 8,
          notes,
        },
        unsigned: { psbt: sel.tx.toPSBT(), scripts, from: draft.from } satisfies Unsigned,
      };
    },
    async signAndBroadcast(prepared, seed) {
      const { psbt, scripts, from } = prepared.unsigned as Unsigned;
      const tx = btc.Transaction.fromPSBT(psbt);
      // Which receive index owns each input?
      const owner: number[] = [];
      for (let i = 0; i < tx.inputsLength; i++) {
        const inp = tx.getInput(i);
        const script = inp.witnessUtxo
          ? toHex(inp.witnessUtxo.script)
          : toHex(prevOutScript(inp.nonWitnessUtxo, inp.index!));
        const idx = scripts[script];
        if (idx === undefined) throw new Error('Input does not belong to this wallet');
        owner.push(idx);
      }
      const needed = [...new Set([0, ...owner])];
      forEachChildKey(seed, spec.parentPath, needed, (index, priv) => {
        const addr = spec.addressOf(secp256k1.getPublicKey(priv, true));
        if (index === 0 && addr !== from) throw new Error('Key does not match sending address');
        owner.forEach((o, i) => {
          if (o === index) tx.signIdx(priv, i);
        });
      });
      tx.finalize();
      return spec.api.broadcast(tx.hex);
    },
    explorerTx: spec.explorerTx,
    explorerAddress: spec.explorerAddress,
  };
}

// ---------- Bitcoin (Esplora / mempool.space) ----------
export function btcNetwork(mode: NetworkMode): BtcNet {
  return mode === 'mainnet' ? btc.NETWORK : btc.TEST_NETWORK;
}

export function btcAdapter(mode: NetworkMode): ChainAdapter {
  const cfg = net(mode, 'btc');
  const network = btcNetwork(mode);
  const sum = (x: any) => BigInt(x.funded_txo_sum) - BigInt(x.spent_txo_sum);
  return utxoAdapter({
    chain: 'btc',
    network,
    label: cfg.label,
    symbol: 'BTC',
    path: (i) => PATHS.btc(cfg.coinType, i),
    parentPath: `m/84'/${cfg.coinType}'/0'/0`,
    addressOf: (pub) => btc.p2wpkh(pub, network).address!,
    legacy: false,
    api: {
      async balance(a) {
        const r = await getJson<any>(`${cfg.esplora}/address/${a}`);
        return sum(r.chain_stats) + sum(r.mempool_stats);
      },
      async hasHistory(a) {
        const r = await getJson<any>(`${cfg.esplora}/address/${a}`);
        return r.chain_stats.tx_count + r.mempool_stats.tx_count > 0;
      },
      async utxos(a) {
        const r = await getJson<{ txid: string; vout: number; value: number; status: { confirmed: boolean } }[]>(`${cfg.esplora}/address/${a}/utxo`);
        return r.map((u) => ({ txid: u.txid, vout: u.vout, value: BigInt(u.value), confirmed: u.status.confirmed }));
      },
      rawTx: (txid) => getText(`${cfg.esplora}/tx/${txid}/hex`),
      async feeRate(level) {
        const f = await getJson<Record<string, number>>(`${cfg.esplora}/fee-estimates`);
        const target = level === 'fast' ? '2' : level === 'slow' ? '24' : '6';
        return f[target] ?? f['6'] ?? 2;
      },
      async broadcast(hex) {
        return (await getText(`${cfg.esplora}/tx`, { method: 'POST', body: hex })).trim();
      },
      async history(a) {
        return parseEsploraTxs(await getJson<any[]>(`${cfg.esplora}/address/${a}/txs`));
      },
    },
    explorerTx: (h) => `${cfg.explorer}/tx/${h}`,
    explorerAddress: (a) => `${cfg.explorer}/address/${a}`,
  });
}

// ---------- Dash (Insight API) ----------
export function dashNetwork(mode: NetworkMode): BtcNet {
  return mode === 'mainnet' ? DASH_MAINNET : DASH_TESTNET;
}

export function dashAdapter(mode: NetworkMode): ChainAdapter {
  const cfg = net(mode, 'dash');
  const network = dashNetwork(mode);
  const addrInfo = (a: string) =>
    getJson<{ balanceSat: number; unconfirmedBalanceSat: number; txApperances: number; unconfirmedTxApperances: number }>(
      `${cfg.insight}/addr/${a}?noTxList=1`,
    );
  return utxoAdapter({
    chain: 'dash',
    network,
    label: cfg.label,
    symbol: 'DASH',
    path: (i) => PATHS.dash(cfg.coinType, i),
    parentPath: `m/44'/${cfg.coinType}'/0'/0`,
    addressOf: (pub) => btc.p2pkh(pub, network).address!,
    legacy: true,
    api: {
      async balance(a) {
        const r = await addrInfo(a);
        return BigInt(r.balanceSat) + BigInt(r.unconfirmedBalanceSat);
      },
      async hasHistory(a) {
        const r = await addrInfo(a);
        return r.txApperances + r.unconfirmedTxApperances > 0;
      },
      async utxos(a) {
        const r = await getJson<{ txid: string; vout: number; satoshis: number; confirmations: number }[]>(`${cfg.insight}/addr/${a}/utxo`);
        return r.map((u) => ({ txid: u.txid, vout: u.vout, value: BigInt(u.satoshis), confirmed: u.confirmations > 0 }));
      },
      async rawTx(txid) {
        return (await getJson<{ rawtx: string }>(`${cfg.insight}/rawtx/${txid}`)).rawtx;
      },
      async feeRate(level) {
        return level === 'fast' ? 3 : level === 'slow' ? 1 : 2; // duffs per byte; Dash minimum is 1
      },
      async broadcast(hex) {
        const r = await getJson<{ txid: string }>(`${cfg.insight}/tx/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rawtx: hex }),
        });
        return r.txid;
      },
      async history(a) {
        return parseInsightTxs(await getJson<any>(`${cfg.insight}/txs?address=${a}&pageNum=0`));
      },
    },
    explorerTx: (h) => `${cfg.explorer}/tx/${h}`,
    explorerAddress: (a) => `${cfg.explorer}/address/${a}`,
  });
}

// ---------- history parsers (exported for tests) ----------
export function parseEsploraTxs(txs: any[]): UtxoTxView[] {
  return (Array.isArray(txs) ? txs : []).map((t) => ({
    hash: String(t.txid),
    time: t.status?.block_time ? t.status.block_time * 1000 : 0,
    status: t.status?.confirmed ? 'confirmed' : 'pending',
    inputs: (t.vin ?? []).map((i: any) => ({ address: i.prevout?.scriptpubkey_address, value: BigInt(i.prevout?.value ?? 0) })),
    outputs: (t.vout ?? []).map((o: any) => ({ address: o.scriptpubkey_address, value: BigInt(o.value ?? 0) })),
    fee: t.fee !== undefined ? BigInt(t.fee) : undefined,
  }));
}

export function parseInsightTxs(r: any): UtxoTxView[] {
  return (Array.isArray(r?.txs) ? r.txs : []).map((t: any) => ({
    hash: String(t.txid),
    time: t.time ? t.time * 1000 : 0,
    status: (t.confirmations ?? 0) > 0 ? 'confirmed' : 'pending',
    inputs: (t.vin ?? []).map((i: any) => ({
      address: i.addr,
      value: i.valueSat !== undefined ? BigInt(i.valueSat) : decimalToUnits(i.value ?? '0', 8),
    })),
    outputs: (t.vout ?? []).map((o: any) => ({ address: o.scriptPubKey?.addresses?.[0], value: decimalToUnits(o.value ?? '0', 8) })),
    fee: t.fees !== undefined ? decimalToUnits(t.fees, 8) : undefined,
  }));
}
