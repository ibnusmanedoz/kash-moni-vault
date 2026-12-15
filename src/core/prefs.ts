// Non-secret preferences. Stored in localStorage; tampering can only change display and warnings.
import type { NetworkMode, TonWalletVersion } from './types';
import type { Fiat } from './prices';

export interface Prefs {
  mode: NetworkMode;
  tonVersion: TonWalletVersion;
  hidden: string[]; // coin ids the user hid
  shown: string[]; // coin ids the user un-hid (overrides visibleByDefault=false)
  known: Record<string, string[]>; // chain -> addresses sent to before
  backedUp: boolean;
  /** `${mode}:${chain}` -> current receive index on UTXO chains (BTC, Dash, Kaspa) */
  receiveIndex: Record<string, number>;
  /** Display currency for fiat equivalents */
  fiat: Fiat;
}

const KEY = 'kmv.prefs.v1';

export const DEFAULT_PREFS: Prefs = {
  mode: 'mainnet',
  tonVersion: 'w5',
  hidden: [],
  shown: [],
  known: {},
  backedUp: false,
  receiveIndex: {},
  fiat: 'usd',
};

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const p = JSON.parse(raw);
    return {
      mode: p.mode === 'testnet' ? 'testnet' : 'mainnet',
      tonVersion: p.tonVersion === 'v4' ? 'v4' : 'w5',
      hidden: Array.isArray(p.hidden) ? p.hidden.filter((x: unknown) => typeof x === 'string') : [],
      shown: Array.isArray(p.shown) ? p.shown.filter((x: unknown) => typeof x === 'string') : [],
      known: typeof p.known === 'object' && p.known ? p.known : {},
      backedUp: !!p.backedUp,
      receiveIndex: cleanIndexes(p.receiveIndex),
      fiat: p.fiat === 'ngn' ? 'ngn' : 'usd',
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Same ceiling as MAX_RECEIVE_INDEX in core/wallet: clamp instead of dropping, so the index never snaps back to 0. */
const MAX_INDEX = 9999;

function cleanIndexes(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') {
    for (const [k, n] of Object.entries(v)) if (Number.isInteger(n) && (n as number) >= 0) out[k] = Math.min(n as number, MAX_INDEX);
  }
  return out;
}

export function savePrefs(p: Prefs): void {
  localStorage.setItem(KEY, JSON.stringify(p));
}

export function clearPrefs(): void {
  localStorage.removeItem(KEY);
}
