// Turns raw chain data into activity lines. Display only: nothing here signs or sends.
import type { HistoryItem } from '../core/types';

/** UTXO-style transaction: what our addresses put in and what came back to them. */
export interface UtxoTxView {
  hash: string;
  time: number;
  status: HistoryItem['status'];
  inputs: { address?: string; value: bigint }[];
  outputs: { address?: string; value: bigint }[];
  fee?: bigint;
}

export function utxoHistoryItem(tx: UtxoTxView, own: Set<string>): HistoryItem {
  const ownIn = tx.inputs.filter((i) => i.address && own.has(i.address)).reduce((s, i) => s + i.value, 0n);
  const ownOut = tx.outputs.filter((o) => o.address && own.has(o.address)).reduce((s, o) => s + o.value, 0n);
  const othersOut = tx.outputs.filter((o) => !o.address || !own.has(o.address));
  const othersSum = othersOut.reduce((s, o) => s + o.value, 0n);
  if (ownIn > 0n) {
    const fee = tx.fee ?? ownIn - ownOut - othersSum;
    if (othersSum === 0n) return { hash: tx.hash, time: tx.time, status: tx.status, direction: 'self', amount: ownOut, fee };
    return { hash: tx.hash, time: tx.time, status: tx.status, direction: 'out', amount: othersSum, fee, counterparty: othersOut[0]?.address };
  }
  const from = tx.inputs.find((i) => i.address)?.address;
  return { hash: tx.hash, time: tx.time, status: tx.status, direction: 'in', amount: ownOut, counterparty: from };
}

/** Merge per-address lists (the same tx can appear for several of our addresses), newest first. */
export function mergeHistory(lists: HistoryItem[][], limit = 25): HistoryItem[] {
  const seen = new Map<string, HistoryItem>();
  for (const l of lists) for (const h of l) if (!seen.has(h.hash)) seen.set(h.hash, h);
  return [...seen.values()]
    .sort((a, b) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0) || b.time - a.time)
    .slice(0, limit);
}

/** "0.12345678" -> 12345678n for 8 decimals. Exact, no floats. */
export function decimalToUnits(value: string | number, decimals: number): bigint {
  const s = typeof value === 'number' ? value.toFixed(decimals) : value.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return 0n;
  const [i, f = ''] = s.split('.');
  return BigInt(i + f.padEnd(decimals, '0').slice(0, decimals));
}

export function base64ToHex(b64: string): string {
  const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
  let out = '';
  for (let i = 0; i < bin.length; i++) out += bin.charCodeAt(i).toString(16).padStart(2, '0');
  return out;
}
