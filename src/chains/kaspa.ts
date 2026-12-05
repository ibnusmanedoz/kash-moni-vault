// SECURITY-REVIEW: Kaspa adapter (key derivation, unsigned tx -> preview, signing).
import { deriveSecp256k1, forEachChildKey } from '../core/keys';
import { toHex, wipe } from '../core/bytes';
import { net, PATHS } from '../core/networks';
import type { ChainAdapter, Coin, NetworkMode, Prepared, SendDraft, SourceAddress } from '../core/types';
import { getJson } from './http';
import { mergeHistory, utxoHistoryItem, type UtxoTxView } from './history';
import {
  addressFromPrivateKey,
  buildSweep,
  buildTransfer,
  decodeAddress,
  payToAddressScript,
  signTxWith,
  submitBody,
  type KaspaTx,
  type KaspaUtxo,
} from './kaspaCore';

interface ApiUtxo {
  outpoint: { transactionId: string; index: number };
  utxoEntry: { amount: string | number; scriptPublicKey: { scriptPublicKey: string } };
}

interface FeeEstimate {
  priorityBucket: { feerate: number };
  normalBuckets: { feerate: number }[];
  lowBuckets: { feerate: number }[];
}

interface Unsigned {
  tx: KaspaTx;
  /** scriptPublicKey hex -> receive index */
  scripts: Record<string, number>;
  from: string;
}

export function kaspaAdapter(mode: NetworkMode): ChainAdapter {
  const cfg = net(mode, 'kaspa');
  const enc = (a: string) => encodeURIComponent(a);

  return {
    chain: 'kaspa',
    multiAddress: true,
    deriveAddress(seed, index = 0) {
      const priv = deriveSecp256k1(seed, PATHS.kaspa(index));
      try {
        return addressFromPrivateKey(priv, cfg.prefix);
      } finally {
        wipe(priv);
      }
    },
    deriveAddresses(seed, indexes) {
      const out: string[] = [];
      forEachChildKey(seed, "m/44'/111111'/0'/0", indexes, (_i, priv) => out.push(addressFromPrivateKey(priv, cfg.prefix)));
      return out;
    },
    validateAddress(address) {
      try {
        decodeAddress(address, cfg.prefix);
        return true;
      } catch {
        return false;
      }
    },
    async hasHistory(address) {
      try {
        const r = await getJson<{ total: number }>(`${cfg.api}/addresses/${enc(address)}/transactions-count`);
        return r.total > 0;
      } catch {
        const r = await getJson<{ balance: string | number }>(`${cfg.api}/addresses/${enc(address)}/balance`);
        return BigInt(r.balance) > 0n;
      }
    },
    async getHistory(_coin, addresses) {
      const own = new Set(addresses);
      const lists = await Promise.all(
        addresses.map((a) =>
          getJson<any[]>(`${cfg.api}/addresses/${enc(a)}/full-transactions?limit=20&resolve_previous_outpoints=light`).then(parseKaspaTxs),
        ),
      );
      return mergeHistory(lists.map((l) => l.map((tx) => utxoHistoryItem(tx, own))));
    },
    async getBalance(_coin: Coin, address) {
      const r = await getJson<{ balance: string | number }>(`${cfg.api}/addresses/${enc(address)}/balance`);
      return BigInt(r.balance);
    },
    async prepare(draft: SendDraft): Promise<Prepared> {
      const fromScript = toHex(payToAddressScript(draft.from, cfg.prefix));
      const toScript = toHex(payToAddressScript(draft.to, cfg.prefix));
      const sources: SourceAddress[] = draft.sources.length ? draft.sources : [{ index: 0, address: draft.from }];
      const scripts: Record<string, number> = {};
      const utxos: KaspaUtxo[] = [];
      const lists = await Promise.all(sources.map((s) => getJson<ApiUtxo[]>(`${cfg.api}/addresses/${enc(s.address)}/utxos`)));
      sources.forEach((src, n) => {
        const script = toHex(payToAddressScript(src.address, cfg.prefix));
        scripts[script] = src.index;
        // Only spend outputs locked to our own script (API may prefix the 2-byte script version).
        for (const u of lists[n]) {
          const spk = u.utxoEntry.scriptPublicKey.scriptPublicKey;
          if (spk !== script && spk !== '0000' + script) continue;
          utxos.push({ txId: u.outpoint.transactionId, index: u.outpoint.index, amount: BigInt(u.utxoEntry.amount), scriptPublicKey: script });
        }
      });
      let feerate = 1;
      try {
        const f = await getJson<FeeEstimate>(`${cfg.api}/info/fee-estimate`);
        feerate =
          draft.feeLevel === 'fast'
            ? f.priorityBucket.feerate
            : draft.feeLevel === 'slow'
              ? (f.lowBuckets[0]?.feerate ?? 1)
              : (f.normalBuckets[0]?.feerate ?? 1);
      } catch {
        feerate = 1;
      }
      const built = draft.max ? buildSweep(utxos, toScript, feerate) : buildTransfer(utxos, toScript, draft.amount, fromScript, feerate);
      // Preview is read back from the built transaction, not from the form.
      const out = built.tx.outputs[0];
      if (out.scriptPublicKey !== toScript) throw new Error('Internal error: output mismatch');
      const notes: string[] = [];
      if (draft.max) notes.push(`Sends all your KAS${utxos.length > 80 ? ' (largest 80 coins; send again for the rest)' : ''}; the network fee is taken out of the amount.`);
      if (built.changeDropped > 0n) notes.push('Leftover change below 0.2 KAS is added to the network fee.');
      if (built.tx.outputs.length > 1) notes.push('Change returns to your main Kaspa address (#0).');
      if (built.tx.inputs.length > 1) notes.push(`Spends ${built.tx.inputs.length} coins from your addresses.`);
      const inSum = built.tx.inputs.reduce((s, i) => s + i.amount, 0n);
      const outSum = built.tx.outputs.reduce((s, o) => s + o.amount, 0n);
      return {
        preview: {
          network: cfg.label,
          to: draft.to,
          amount: out.amount,
          amountSymbol: draft.coin.symbol,
          amountDecimals: 8,
          fee: inSum - outSum,
          feeSymbol: 'KAS',
          feeDecimals: 8,
          notes,
        },
        unsigned: { tx: built.tx, scripts, from: draft.from } satisfies Unsigned,
      };
    },
    async signAndBroadcast(prepared, seed) {
      const { tx, scripts, from } = prepared.unsigned as Unsigned;
      const owner = tx.inputs.map((i) => {
        const idx = scripts[i.scriptPublicKey];
        if (idx === undefined) throw new Error('Input does not belong to this wallet');
        return idx;
      });
      const keys = new Map<number, Uint8Array>();
      let body: string;
      try {
        forEachChildKey(seed, "m/44'/111111'/0'/0", [...new Set([0, ...owner])], (index, priv) => {
          // Check each key really owns the script we are about to spend.
          const script = toHex(payToAddressScript(addressFromPrivateKey(priv, cfg.prefix), cfg.prefix));
          if (index === 0 && addressFromPrivateKey(priv, cfg.prefix) !== from) throw new Error('Key does not match sending address');
          if (scripts[script] !== index) throw new Error('Key does not match input');
          keys.set(index, new Uint8Array(priv)); // copy: forEachChildKey wipes its buffer
        });
        body = submitBody(tx, signTxWith(tx, (i) => keys.get(owner[i])!));
      } finally {
        keys.forEach((k) => wipe(k));
      }
      const r = await getJson<{ transactionId?: string; error?: string }>(`${cfg.api}/transactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      if (!r?.transactionId) throw new Error(r?.error || 'Broadcast failed');
      return r.transactionId;
    },
    explorerTx: (h) => `${cfg.explorer}/txs/${h}`,
    explorerAddress: (a) => `${cfg.explorer}/addresses/${a}`,
  };
}

export function parseKaspaTxs(txs: any[]): UtxoTxView[] {
  return (Array.isArray(txs) ? txs : []).map((t) => ({
    hash: String(t.transaction_id),
    time: Number(t.block_time ?? 0),
    status: t.is_accepted ? 'confirmed' : 'pending',
    inputs: (t.inputs ?? []).map((i: any) => ({ address: i.previous_outpoint_address, value: BigInt(i.previous_outpoint_amount ?? 0) })),
    outputs: (t.outputs ?? []).map((o: any) => ({ address: o.script_public_key_address, value: BigInt(o.amount ?? 0) })),
  }));
}
