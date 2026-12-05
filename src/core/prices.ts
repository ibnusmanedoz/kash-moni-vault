// Fiat prices (USD / NGN) for display only. Never used to build or size a transaction.
// Prices come from CoinGecko's public API: it sees that someone asked for prices, never your addresses.
import type { Coin } from './types';

export type Fiat = 'usd' | 'ngn';
export const PRICE_API = 'https://api.coingecko.com/api/v3';
export const PRICE_SCALE_DIGITS = 8; // prices are stored as integers x 10^8
const CACHE_KEY = 'kmv.prices.v1';
const FRESH_MS = 2 * 60 * 1000;

/** CoinGecko ids. Gram is listed under its old id or the new one; whichever answers is used. */
const GECKO: Record<string, string[]> = {
  btc: ['bitcoin'],
  eth: ['ethereum'],
  'arb-eth': ['ethereum'],
  bnb: ['binancecoin'],
  pol: ['polygon-ecosystem-token'],
  trx: ['tron'],
  gram: ['the-open-network', 'gram'],
  kas: ['kaspa'],
  dash: ['dash'],
};
const USDT_ID = 'tether';

export function geckoIdsFor(coin: Coin): string[] {
  if (coin.symbol === 'USDT') return [USDT_ID];
  return GECKO[coin.id] ?? [];
}

export function allGeckoIds(): string[] {
  return [...new Set([...Object.values(GECKO).flat(), USDT_ID])].sort();
}

/** id -> fiat -> price x 10^8 */
export type PriceTable = Record<string, Partial<Record<Fiat, bigint>>>;

export interface PriceState {
  table: PriceTable;
  at: number; // epoch ms of the data
  stale: boolean;
}

/** Exact decimal -> scaled integer, without float arithmetic on the result. */
export function toScaled(price: number): bigint | undefined {
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) return undefined;
  const [i, f = ''] = price.toFixed(PRICE_SCALE_DIGITS).split('.');
  return BigInt(i + f.padEnd(PRICE_SCALE_DIGITS, '0').slice(0, PRICE_SCALE_DIGITS));
}

export function parsePriceResponse(json: unknown): PriceTable {
  const out: PriceTable = {};
  if (!json || typeof json !== 'object') return out;
  for (const [id, v] of Object.entries(json as Record<string, any>)) {
    const usd = toScaled(v?.usd);
    const ngn = toScaled(v?.ngn);
    if (usd !== undefined || ngn !== undefined) out[id] = { usd, ngn };
  }
  return out;
}

export function priceOf(coin: Coin, fiat: Fiat, table: PriceTable): bigint | undefined {
  for (const id of geckoIdsFor(coin)) {
    const p = table[id]?.[fiat];
    if (p !== undefined) return p;
  }
  return undefined;
}

/** Value in hundredths of the fiat unit (cents / kobo). */
export function fiatValue(amount: bigint, decimals: number, priceScaled: bigint): bigint {
  return (amount * priceScaled) / 10n ** BigInt(decimals + PRICE_SCALE_DIGITS - 2);
}

export function formatFiat(hundredths: bigint, fiat: Fiat): string {
  const sym = fiat === 'usd' ? '$' : '₦';
  if (hundredths === 0n) return `${sym}0.00`;
  if (hundredths < 1n) return `< ${sym}0.01`;
  const whole = (hundredths / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (hundredths % 100n).toString().padStart(2, '0');
  return `${sym}${whole}.${frac}`;
}

/** Unit price, e.g. "1 BTC = $97,000.00". Small prices keep more digits. */
export function formatUnitPrice(priceScaled: bigint, fiat: Fiat): string {
  const sym = fiat === 'usd' ? '$' : '₦';
  const s = priceScaled.toString().padStart(PRICE_SCALE_DIGITS + 1, '0');
  const whole = s.slice(0, -PRICE_SCALE_DIGITS).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let frac = s.slice(-PRICE_SCALE_DIGITS);
  frac = priceScaled >= 100n * 10n ** 8n ? frac.slice(0, 2) : frac.slice(0, 4);
  return `${sym}${whole}.${frac}`;
}

function serialize(t: PriceTable): string {
  return JSON.stringify(t, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

function deserialize(s: string): PriceTable {
  const raw = JSON.parse(s) as Record<string, Record<string, string>>;
  const out: PriceTable = {};
  for (const [id, v] of Object.entries(raw)) {
    out[id] = {};
    for (const f of ['usd', 'ngn'] as Fiat[]) if (typeof v[f] === 'string' && /^\d+$/.test(v[f])) out[id][f] = BigInt(v[f]);
  }
  return out;
}

export function loadCachedPrices(): PriceState | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw);
    return { table: deserialize(c.table), at: c.at, stale: Date.now() - c.at > FRESH_MS };
  } catch {
    return null;
  }
}

let inflight: Promise<PriceState> | null = null;

/** Fetches prices unless the cache is fresh. Falls back to the cache (marked stale) on failure. */
export async function getPrices(force = false): Promise<PriceState | null> {
  const cached = loadCachedPrices();
  if (cached && !cached.stale && !force) return cached;
  if (!inflight) {
    inflight = (async () => {
      const url = `${PRICE_API}/simple/price?ids=${allGeckoIds().join(',')}&vs_currencies=usd,ngn`;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!res.ok) throw new Error(`Price service ${res.status}`);
        const table = parsePriceResponse(await res.json());
        const state = { table, at: Date.now(), stale: false };
        localStorage.setItem(CACHE_KEY, JSON.stringify({ at: state.at, table: serialize(table) }));
        return state;
      } finally {
        clearTimeout(t);
        inflight = null;
      }
    })();
  }
  try {
    return await inflight;
  } catch {
    return cached ? { ...cached, stale: true } : null;
  }
}
