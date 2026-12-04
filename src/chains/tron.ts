// SECURITY-REVIEW: Tron adapter (TRX and TRC-20 USDT). Transactions are built locally (tronCore.ts).
import { deriveSecp256k1 } from '../core/keys';
import { fromHex, toHex, wipe } from '../core/bytes';
import { net, PATHS } from '../core/networks';
import type { ChainAdapter, NetworkMode, Prepared, SendDraft } from '../core/types';
import { getJson } from './http';
import {
  decodeTronAddress,
  encodeRaw,
  encodeSigned,
  encodeTronAddress,
  isTronAddress,
  readTrc20Transfer,
  signRaw,
  trc20TransferData,
  tronAddressFromPrivateKey,
  txIdOf,
  type TronRawTx,
} from './tronCore';

const SUN = 1_000_000n;
const MAX_FEE_LIMIT = 150n * SUN;

interface Unsigned {
  raw: TronRawTx;
  from: string;
}

export function tronAdapter(mode: NetworkMode): ChainAdapter {
  const cfg = net(mode, 'tron');
  const post = <T>(path: string, body: unknown) =>
    getJson<T>(`${cfg.api}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  async function trxBalance(address: string): Promise<bigint> {
    const r = await post<{ balance?: number }>('/wallet/getaccount', { address, visible: true });
    return BigInt(r.balance ?? 0);
  }

  async function accountExists(address: string): Promise<boolean> {
    const r = await post<Record<string, unknown>>('/wallet/getaccount', { address, visible: true });
    return !!r && Object.keys(r).length > 0;
  }

  async function constantCall(owner: string, contract: string, selector: string, parameter: string) {
    const r = await post<{ constant_result?: string[]; energy_used?: number; result?: { result?: boolean; message?: string } }>(
      '/wallet/triggerconstantcontract',
      { owner_address: owner, contract_address: contract, function_selector: selector, parameter, visible: true },
    );
    return r;
  }

  async function chainParam(name: string, fallback: bigint): Promise<bigint> {
    try {
      const r = await getJson<{ chainParameter: { key: string; value?: number }[] }>(`${cfg.api}/wallet/getchainparameters`);
      const p = r.chainParameter.find((x) => x.key === name);
      return p?.value !== undefined ? BigInt(p.value) : fallback;
    } catch {
      return fallback;
    }
  }

  async function tokenBalance(contract: string, address: string): Promise<bigint> {
    const param = toHex(decodeTronAddress(address).slice(1)).padStart(64, '0');
    const r = await constantCall(address, contract, 'balanceOf(address)', param);
    const hex = r.constant_result?.[0];
    return hex ? BigInt('0x' + hex) : 0n;
  }

  return {
    chain: 'tron',
    multiAddress: false,
    deriveAddress(seed) {
      const priv = deriveSecp256k1(seed, PATHS.tron);
      try {
        return tronAddressFromPrivateKey(priv);
      } finally {
        wipe(priv);
      }
    },
    validateAddress: isTronAddress,
    async getBalance(coin, address) {
      return coin.contract ? tokenBalance(coin.contract, address) : trxBalance(address);
    },
    async prepare(draft: SendDraft): Promise<Prepared> {
      const owner = decodeTronAddress(draft.from);
      const to = decodeTronAddress(draft.to);
      const [block, trx, receiverExists] = await Promise.all([
        post<{ blockID: string; block_header: { raw_data: { number: number; timestamp: number } } }>('/wallet/getnowblock', {}),
        trxBalance(draft.from),
        accountExists(draft.to),
      ]);
      const num = BigInt(block.block_header.raw_data.number);
      const numBytes = new Uint8Array(8);
      new DataView(numBytes.buffer).setBigUint64(0, num, false);
      const ts = BigInt(block.block_header.raw_data.timestamp);
      const base = {
        refBlockBytes: numBytes.slice(6, 8),
        refBlockHash: fromHex(block.blockID).slice(8, 16),
        expiration: ts + 10n * 60n * 1000n,
        timestamp: ts,
      };
      const notes: string[] = [];
      let raw: TronRawTx;
      let maxFee: bigint;

      if (!draft.coin.contract) {
        raw = { ...base, contract: { kind: 'transfer', owner, to, amount: draft.amount } };
        // Bandwidth (~270 bytes) is usually free once a day; activating a new account costs about 1.1 TRX.
        maxFee = receiverExists ? 300_000n : 1_100_000n + 300_000n;
        if (!receiverExists) notes.push('This address has never been used on Tron. Activating it costs about 1.1 TRX extra.');
        if (trx < draft.amount + maxFee) throw new Error('Not enough TRX for amount plus network fee');
      } else {
        const contract = decodeTronAddress(draft.coin.contract);
        const data = trc20TransferData(to, draft.amount);
        const [bal, sim, energyFee] = await Promise.all([
          tokenBalance(draft.coin.contract, draft.from),
          constantCall(draft.from, draft.coin.contract, 'transfer(address,uint256)', toHex(data.slice(4))),
          chainParam('getEnergyFee', 210n),
        ]);
        if (bal < draft.amount) throw new Error(`Not enough ${draft.coin.symbol}`);
        if (sim.result && sim.result.result === false) throw new Error('Tron node rejected the simulated transfer');
        const energy = BigInt(sim.energy_used ?? 130_000);
        const estimate = energy * energyFee + 350_000n; // energy burn + bandwidth
        maxFee = estimate * 2n > MAX_FEE_LIMIT ? MAX_FEE_LIMIT : estimate * 2n;
        if (maxFee < 20n * SUN) maxFee = 20n * SUN;
        raw = { ...base, feeLimit: maxFee, contract: { kind: 'trigger', owner, contractAddress: contract, data } };
        notes.push(`USDT transfers burn TRX for energy. Estimated about ${fmtTrx(estimate)} TRX; the limit shown is the most it can cost.`);
        if (trx < estimate) throw new Error(`Not enough TRX for the network fee. You need about ${fmtTrx(estimate)} TRX.`);
        if (!receiverExists) notes.push('Receiver has never used Tron, so this transfer costs more energy.');
      }

      // Preview is read back from the transaction we will sign.
      const shown =
        raw.contract.kind === 'transfer'
          ? { to: encodeTronAddress(raw.contract.to), amount: raw.contract.amount }
          : (() => {
              const t = readTrc20Transfer(raw.contract.data);
              return { to: encodeTronAddress(t.to), amount: t.amount };
            })();
      return {
        preview: {
          network: cfg.label,
          to: shown.to,
          amount: shown.amount,
          amountSymbol: draft.coin.symbol,
          amountDecimals: draft.coin.decimals,
          fee: maxFee,
          feeSymbol: 'TRX',
          feeDecimals: 6,
          notes,
        },
        unsigned: { raw, from: draft.from } satisfies Unsigned,
      };
    },
    async signAndBroadcast(prepared, seed) {
      const { raw, from } = prepared.unsigned as Unsigned;
      const bytes = encodeRaw(raw);
      const priv = deriveSecp256k1(seed, PATHS.tron);
      let signed: string;
      try {
        if (tronAddressFromPrivateKey(priv) !== from) throw new Error('Key does not match sending address');
        signed = encodeSigned(bytes, signRaw(bytes, priv));
      } finally {
        wipe(priv);
      }
      const r = await post<{ result?: boolean; txid?: string; code?: string; message?: string }>('/wallet/broadcasthex', { transaction: signed });
      if (!r.result) {
        let msg = r.message ?? r.code ?? 'Broadcast failed';
        try {
          if (/^[0-9a-f]+$/i.test(msg)) msg = new TextDecoder().decode(fromHex(msg));
        } catch {
          /* keep original */
        }
        throw new Error(msg);
      }
      return r.txid ?? toHex(txIdOf(bytes));
    },
    explorerTx: (h) => `${cfg.explorer}/transaction/${h}`,
    explorerAddress: (a) => `${cfg.explorer}/address/${a}`,
  };
}

function fmtTrx(sun: bigint): string {
  return (Number(sun) / 1e6).toFixed(2);
}
