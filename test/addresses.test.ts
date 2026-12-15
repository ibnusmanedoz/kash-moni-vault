import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mnemonicToSeed } from '../src/core/keys';
import { createVault } from '../src/core/vault';
import { getAdapter } from '../src/chains';
import { LOOKAHEAD, MAX_RECEIVE_INDEX, addToBook, addressKey, deriveAllAddresses, deriveReceiveRange, moreReceiveAddresses, unlock } from '../src/core/wallet';
import { LOCK_AFTER_OPTIONS, loadPrefs } from '../src/core/prefs';
import { TEST_MNEMONIC } from './fixtures';

const store = vi.hoisted(() => ({ vault: null as string | null, session: null as { until: number; addresses: Record<string, string>; v?: number } | null }));

vi.mock('../src/platform', () => ({
  SESSION_MINUTES: 5,
  platform: {
    name: 'web-dev',
    loadVault: async () => store.vault,
    saveVault: async (j: string) => {
      store.vault = j;
    },
    clearVault: async () => {
      store.vault = null;
    },
    loadSession: async () => store.session,
    saveSession: async (s: { until: number; addresses: Record<string, string> }) => {
      store.session = s;
    },
    clearSession: async () => {
      store.session = null;
    },
    onShouldLock: () => {},
    onBack: () => {},
  },
}));

const PASSWORD = 'correct horse battery staple';
const seed = mnemonicToSeed(TEST_MNEMONIC);
const A = (c: Parameters<typeof getAdapter>[0], mode: 'mainnet' | 'testnet' = 'mainnet') => getAdapter(c, mode, 'w5');

// Fast KDF: these tests exercise address derivation, not the KDF cost.
const WEAK_KDF = { alg: 'argon2id' as const, m: 8, t: 1, p: 1 };

describe('deriving fresh receive addresses on demand', () => {
  it('derives the next indexes without any lookahead pool', () => {
    const from = LOOKAHEAD * 3 + 7; // far past what an unlock ever derived
    const list = deriveReceiveRange(seed, 'mainnet', 'dash', from, 4);
    expect(list).toEqual([0, 1, 2, 3].map((i) => A('dash').deriveAddress(seed, from + i)));
    expect(new Set(list).size).toBe(4);
  });

  it('agrees with the addresses derived at unlock for the same indexes', () => {
    const book = deriveAllAddresses(seed, { 'mainnet:dash': 6 });
    const list = deriveReceiveRange(seed, 'mainnet', 'dash', 4, 4);
    list.forEach((a, i) => expect(a).toBe(book[addressKey('mainnet', 'dash', 'w5', 4 + i)]));
  });

  it('works the same for BTC and Kaspa, and keeps testnet separate', () => {
    expect(deriveReceiveRange(seed, 'mainnet', 'btc', 25, 2)).toEqual([25, 26].map((i) => A('btc').deriveAddress(seed, i)));
    expect(deriveReceiveRange(seed, 'mainnet', 'kaspa', 25, 2)).toEqual([25, 26].map((i) => A('kaspa').deriveAddress(seed, i)));
    const main = deriveReceiveRange(seed, 'mainnet', 'dash', 0, 1)[0];
    const test = deriveReceiveRange(seed, 'testnet', 'dash', 0, 1)[0];
    expect(test).not.toBe(main);
  });

  it('refuses chains that only ever have one address', () => {
    for (const chain of ['tron', 'eth', 'bsc', 'polygon', 'arbitrum'] as const) {
      expect(() => deriveReceiveRange(seed, 'mainnet', chain, 1, 2)).toThrow(/one permanent address/);
    }
  });

  it('rotates TON on wallet v5 and refuses it on v4 (which has a single address)', () => {
    const w5 = getAdapter('ton', 'mainnet', 'w5');
    const v4 = getAdapter('ton', 'mainnet', 'v4');
    expect(w5.multiAddress).toBe(true);
    expect(v4.multiAddress).toBe(false);
    expect(deriveReceiveRange(seed, 'mainnet', 'ton', 3, 2)).toEqual([
      w5.deriveAddress(seed, 3),
      w5.deriveAddress(seed, 4),
    ]);
    expect(() => v4.deriveAddress(seed, 1)).toThrow(/single address/);
  });

  it('refuses nonsensical ranges instead of deriving junk', () => {
    expect(() => deriveReceiveRange(seed, 'mainnet', 'dash', -1, 2)).toThrow();
    expect(() => deriveReceiveRange(seed, 'mainnet', 'dash', 1.5, 2)).toThrow();
    expect(() => deriveReceiveRange(seed, 'mainnet', 'dash', 0, 0)).toThrow();
    expect(() => deriveReceiveRange(seed, 'mainnet', 'dash', 0, 101)).toThrow();
    expect(() => deriveReceiveRange(seed, 'mainnet', 'dash', 0, -3)).toThrow();
  });

  it('merges into the address book without touching the old one', () => {
    const before = { [addressKey('mainnet', 'dash', 'w5', 0)]: 'Xold0' };
    const after = addToBook(before, 'mainnet', 'dash', 1, ['Xnew1', 'Xnew2']);
    expect(after[addressKey('mainnet', 'dash', 'w5', 0)]).toBe('Xold0');
    expect(after[addressKey('mainnet', 'dash', 'w5', 1)]).toBe('Xnew1');
    expect(after[addressKey('mainnet', 'dash', 'w5', 2)]).toBe('Xnew2');
    expect(Object.keys(before)).toEqual([addressKey('mainnet', 'dash', 'w5', 0)]);
  });
});

describe('receive index in prefs', () => {
  it('clamps a runaway index instead of dropping it (so the screen never jumps back to an old address)', () => {
    const kv = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => kv.get(k) ?? null,
      setItem: (k: string, v: string) => void kv.set(k, v),
      removeItem: (k: string) => void kv.delete(k),
    };
    kv.set('kmv.prefs.v1', JSON.stringify({ receiveIndex: { 'mainnet:dash': 12345, 'mainnet:btc': 7 } }));
    const p = loadPrefs();
    expect(p.receiveIndex['mainnet:dash']).toBe(MAX_RECEIVE_INDEX);
    expect(p.receiveIndex['mainnet:btc']).toBe(7);
  });

  it('moves the old TON rotation index into tonLegacy once and starts TON numbering again at 0', () => {
    const kv = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => kv.get(k) ?? null,
      setItem: (k: string, v: string) => void kv.set(k, v),
      removeItem: (k: string) => void kv.delete(k),
    };
    // A v0.7.1 prefs file: TON had handed out old addresses #1..#3 (subwallets of account 0).
    kv.set('kmv.prefs.v1', JSON.stringify({ receiveIndex: { 'mainnet:ton': 3, 'mainnet:btc': 2 } }));
    const first = loadPrefs();
    expect(first.tonLegacy).toBe(3);
    expect(first.receiveIndex['mainnet:ton']).toBeUndefined();
    expect(first.receiveIndex['mainnet:btc']).toBe(2);

    // Saved straight away, so new TON indexes never get counted as old addresses later.
    kv.set('kmv.prefs.v1', JSON.stringify({ ...JSON.parse(kv.get('kmv.prefs.v1')!), receiveIndex: { 'mainnet:ton': 5 } }));
    const second = loadPrefs();
    expect(second.tonLegacy).toBe(3);
    expect(second.receiveIndex['mainnet:ton']).toBe(5);

    // A fresh install migrates to "no old addresses".
    kv.delete('kmv.prefs.v1');
    expect(loadPrefs().tonLegacy).toBe(0);
  });
});

describe('auto-lock time (how long the login lasts)', () => {
  const stubPrefs = (saved?: unknown) => {
    const kv = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => kv.get(k) ?? null,
      setItem: (k: string, v: string) => void kv.set(k, v),
      removeItem: (k: string) => void kv.delete(k),
    };
    if (saved !== undefined) kv.set('kmv.prefs.v1', JSON.stringify(saved));
  };

  it('defaults to the platform session length when the user never picked one', () => {
    stubPrefs();
    expect(loadPrefs().lockAfter).toBe(5);
  });

  it('keeps one of the offered durations', () => {
    for (const m of LOCK_AFTER_OPTIONS) {
      stubPrefs({ fiat: 'ngn', lockAfter: m });
      const p = loadPrefs();
      expect(p.lockAfter).toBe(m);
      expect(p.fiat).toBe('ngn'); // the rest of the prefs file is untouched
    }
  });

  it('falls back to the default when the saved duration is not one of the offered ones', () => {
    for (const bad of [0, -30, 1, 7, 99999, '60', null, 60.5]) {
      stubPrefs({ lockAfter: bad });
      expect(loadPrefs().lockAfter).toBe(5);
    }
  });

  it('unlocking stamps the session with the chosen duration, so a reload in that window stays logged in', async () => {
    stubPrefs({ lockAfter: 240 });
    const { vault } = await createVault(TEST_MNEMONIC, PASSWORD, WEAK_KDF);
    store.vault = JSON.stringify(vault);
    store.session = null;
    const before = Date.now();
    await unlock(PASSWORD, {});
    const left = store.session!.until - before;
    expect(left).toBeGreaterThanOrEqual(240 * 60_000 - 1000);
    expect(left).toBeLessThanOrEqual(240 * 60_000 + 30_000);
  });
});

describe('moreReceiveAddresses (needs the password)', () => {
  beforeEach(async () => {
    const { vault } = await createVault(TEST_MNEMONIC, PASSWORD, WEAK_KDF);
    store.vault = JSON.stringify(vault);
    store.session = null;
  });

  it('derives past the pool, merges, and saves them in the session', async () => {
    const book = deriveAllAddresses(seed, { 'mainnet:dash': 9 }); // pool runs out at index 9
    const from = 10;
    const next = await moreReceiveAddresses(PASSWORD, 'mainnet', 'dash', from, 20, book);

    expect(next[addressKey('mainnet', 'dash', 'w5', from)]).toBe(A('dash').deriveAddress(seed, from));
    expect(next[addressKey('mainnet', 'dash', 'w5', from + 19)]).toBe(A('dash').deriveAddress(seed, from + 19));
    expect(next[addressKey('mainnet', 'dash', 'w5', 0)]).toBe(book[addressKey('mainnet', 'dash', 'w5', 0)]);
    // Nothing lost: every address from before is still there.
    for (const [k, v] of Object.entries(book)) expect(next[k]).toBe(v);
    // Session keeps them, so leaving the coin screen and coming back does not need the password again.
    expect(store.session?.addresses[addressKey('mainnet', 'dash', 'w5', from + 19)]).toBe(A('dash').deriveAddress(seed, from + 19));
    expect(store.session!.until).toBeGreaterThan(Date.now());
  });

  it('rejects a wrong password without deriving or saving anything', async () => {
    const book = deriveAllAddresses(seed, {});
    await expect(moreReceiveAddresses('wrong password!!', 'mainnet', 'dash', 10, 5, book)).rejects.toThrow(/Wrong password/);
    expect(store.session).toBeNull();
  });

  it('rejects a chain with one address', async () => {
    const book = deriveAllAddresses(seed, {});
    await expect(moreReceiveAddresses(PASSWORD, 'mainnet', 'tron', 1, 5, book)).rejects.toThrow(/one permanent address/);
  });
});
