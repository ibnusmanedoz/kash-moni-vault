// Non-secret preferences. Stored in localStorage; tampering can only change display and warnings.
import { SESSION_MINUTES } from '../platform';
import type { NetworkMode, TonWalletVersion } from './types';
import type { Fiat } from './prices';

/** Idle auto-lock durations offered in Settings, in minutes. */
export const LOCK_AFTER_OPTIONS = [5, 15, 30, 60, 240, 480] as const;

export interface Prefs {
  mode: NetworkMode;
  tonVersion: TonWalletVersion;
  hidden: string[]; // coin ids the user hid
  shown: string[]; // coin ids the user un-hid (overrides visibleByDefault=false)
  known: Record<string, string[]>; // chain -> addresses sent to before
  backedUp: boolean;
  /** `${mode}:${chain}` -> current receive index on chains that hand out a fresh address */
  receiveIndex: Record<string, number>;
  /**
   * TON: how many old addresses (v0.7.0/v0.7.1 subwallet numbers of account 0, 1..n) were handed
   * out before TON switched to one account key per address. Kept only so those stay spendable.
   */
  tonLegacy: number;
  /** Display currency for fiat equivalents */
  fiat: Fiat;
  /**
   * Minutes without a tap or key press before the wallet locks itself (one of LOCK_AFTER_OPTIONS).
   * Also the lifetime of the unlocked session, so a reload in that window stays unlocked.
   */
  lockAfter: number;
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
  tonLegacy: 0,
  fiat: 'usd',
  lockAfter: SESSION_MINUTES,
};

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const p = JSON.parse(raw);
    const receiveIndex = cleanIndexes(p.receiveIndex);
    // One-time migration to per-account TON keys: whatever index the old rotation had reached were
    // subwallet addresses that are now "legacy", and the fresh numbering starts again at account 0.
    let tonLegacy = cleanLegacy(p.tonLegacy);
    if (p.tonLegacy === undefined) {
      // Saved straight away, so later loads read the number instead of working it out again.
      tonLegacy = Math.min(receiveIndex['mainnet:ton'] ?? 0, MAX_LEGACY);
      delete receiveIndex['mainnet:ton'];
      localStorage.setItem(KEY, JSON.stringify({ ...p, receiveIndex, tonLegacy }));
    }
    return {
      mode: p.mode === 'testnet' ? 'testnet' : 'mainnet',
      tonVersion: p.tonVersion === 'v4' ? 'v4' : 'w5',
      hidden: Array.isArray(p.hidden) ? p.hidden.filter((x: unknown) => typeof x === 'string') : [],
      shown: Array.isArray(p.shown) ? p.shown.filter((x: unknown) => typeof x === 'string') : [],
      known: typeof p.known === 'object' && p.known ? p.known : {},
      backedUp: !!p.backedUp,
      receiveIndex,
      tonLegacy,
      fiat: p.fiat === 'ngn' ? 'ngn' : 'usd',
      lockAfter: cleanLockAfter(p.lockAfter),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Same ceiling as MAX_RECEIVE_INDEX in core/wallet: clamp instead of dropping, so the index never snaps back to 0. */
const MAX_INDEX = 9999;

/** Same ceiling as MAX_TON_LEGACY in core/wallet: legacy addresses are only ever scanned. */
const MAX_LEGACY = 50;

/** Only durations from the offered list are accepted; anything else falls back to the platform default. */
function cleanLockAfter(v: unknown): number {
  return LOCK_AFTER_OPTIONS.includes(v as (typeof LOCK_AFTER_OPTIONS)[number]) ? (v as number) : SESSION_MINUTES;
}

function cleanLegacy(v: unknown): number {
  return Number.isInteger(v) && (v as number) >= 0 ? Math.min(v as number, MAX_LEGACY) : 0;
}

function cleanIndexes(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') {
    for (const [k, n] of Object.entries(v)) if (Number.isInteger(n) && (n as number) >= 0) out[k] = Math.min(n as number, MAX_INDEX);
  }
  return out;
}

/** Short label for a lockAfter value, e.g. 240 -> "4 hours". */
export function lockAfterLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  return minutes === 60 ? '1 hour' : `${minutes / 60} hours`;
}

export function savePrefs(p: Prefs): void {
  localStorage.setItem(KEY, JSON.stringify(p));
}

export function clearPrefs(): void {
  localStorage.removeItem(KEY);
}
