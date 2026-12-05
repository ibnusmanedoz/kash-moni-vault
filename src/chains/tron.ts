// SECURITY-REVIEW: Tron adapter (TRX and TRC-20 USDT). Transactions are built locally (tronCore.ts).
import { deriveSecp256k1 } from '../core/keys';
import { fromHex, toHex, wipe } from '../core/bytes';
import { net, PATHS } from '../core/networks';
import type { ChainAdapter, HistoryItem, NetworkMode, Prepared, SendDraft } from '../core/types';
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
    async getHistory(coin, addresses) {
      const me = addresses[0];
      if (coin.contract) {
        const r = await getJson<any>(`${cfg.api}/v1/accounts/${me}/transactions/trc20?limit=25&contract_address=${coin.contract}`);
        return parseTrc20History(r, me);
      }
      const r = await getJson<any>(`${cfg.api}/v1/accounts/${me}/transactions?limit=40`);
      return parseTrxHistory(r, me);
    },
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
        // Bandwidth (~270 bytes) is usually free once a day; activating a new account costs about 1.1 TRX.
        maxFee = receiverExists ? 300_000n : 1_100_000n + 300_000n;
        const amount = draft.max ? trx - maxFee : draft.amount;
        if (amount <= 0n) throw new Error('Not enough TRX to cover the network fee');
        raw = { ...base, contract: { kind: 'transfer', owner, to, amount } };
        if (draft.max) notes.push('Sends all your TRX except what the network fee may need. Unused fee stays in your wallet.');
        if (!receiverExists) notes.push('This address has never been used on Tron. Activating it costs about 1.1 TRX extra.');
        if (trx < amount + maxFee) throw new Error('Not enough TRX for amount plus network fee');
      } else {
        const contract = decodeTronAddress(draft.coin.contract);
        const bal = await tokenBalance(draft.coin.contract, draft.from);
        const amount = draft.max ? bal : draft.amount;
        if (amount <= 0n) throw new Error(`No ${draft.coin.symbol} to send`);
        const data = trc20TransferData(to, amount);
        const [sim, energyFee] = await Promise.all([
          constantCall(draft.from, draft.coin.contract, 'transfer(address,uint256)', toHex(data.slice(4))),
          chainParam('getEnergyFee', 210n),
        ]);
        if (bal < amount) throw new Error(`Not enough ${draft.coin.symbol}`);
        if (draft.max) notes.push(`Sends your whole ${draft.coin.symbol} balance.`);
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

// ---------- TronGrid history parsers (exported for tests) ----------
function toBase58(addr: string | undefined): string | undefined {
  if (!addr) return undefined;
  if (addr.startsWith('T')) return addr;
  try {
    return encodeTronAddress(fromHex(addr));
  } catch {
    return undefined;
  }
}

export function parseTrxHistory(r: any, me: string): HistoryItem[] {
  const out: HistoryItem[] = [];
  for (const t of Array.isArray(r?.data) ? r.data : []) {
    const c = t.raw_data?.contract?.[0];
    if (c?.type !== 'TransferContract') continue; // TRX transfers only; USDT shows in its own list
    const v = c.parameter?.value ?? {};
    const from = toBase58(v.owner_address);
    const to = toBase58(v.to_address);
    const outgoing = from === me;
    const ok = (t.ret?.[0]?.contractRet ?? 'SUCCESS') === 'SUCCESS';
    out.push({
      hash: String(t.txID),
      time: Number(t.block_timestamp ?? 0),
      direction: outgoing && to === me ? 'self' : outgoing ? 'out' : 'in',
      amount: BigInt(v.amount ?? 0),
      counterparty: outgoing ? to : from,
      fee: t.ret?.[0]?.fee !== undefined ? BigInt(t.ret[0].fee) : undefined,
      status: ok ? 'confirmed' : 'failed',
    });
  }
  return out.slice(0, 25);
}

export function parseTrc20History(r: any, me: string): HistoryItem[] {
  return (Array.isArray(r?.data) ? r.data : [])
    .filter((t: any) => !t.type || t.type === 'Transfer')
    .map((t: any) => {
      const outgoing = t.from === me;
      return {
        hash: String(t.transaction_id),
        time: Number(t.block_timestamp ?? 0),
        direction: outgoing && t.to === me ? 'self' : outgoing ? 'out' : 'in',
        amount: BigInt(t.value ?? 0),
        counterparty: outgoing ? t.to : t.from,
        status: 'confirmed',
      } satisfies HistoryItem;
    })
    .slice(0, 25);
}
