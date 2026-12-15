import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromBase64 } from '../src/core/bytes';
import { mnemonicToSeed } from '../src/core/keys';
import { createVault, decryptWithKey, parseVault } from '../src/core/vault';
import { getAdapter } from '../src/chains';
import {
  addressKey,
  changePassword,
  deriveAllAddresses,
  disableFingerprint,
  enableFingerprint,
  fingerprintStatus,
  moreReceiveAddressesWithFingerprint,
  unlock,
  unlockWithFingerprint,
  withSeedByFingerprint,
} from '../src/core/wallet';
import { TEST_MNEMONIC } from './fixtures';

// Fake stand-in for the Android Keystore + BiometricPrompt plugin: "wrapped" is what the phone would
// hold encrypted; retrieve() only hands it back because the test asked for a fingerprint.
const store = vi.hoisted(() => ({
  vault: null as string | null,
  session: null as { until: number; addresses: Record<string, string> } | null,
  wrapped: null as string | null,
  retrievals: 0,
}));

vi.mock('../src/platform', () => ({
  SESSION_MINUTES: 5,
  platform: {
    name: 'android',
    loadVault: async () => store.vault,
    saveVault: async (j: string) => {
      store.vault = j;
    },
    clearVault: async () => {
      store.vault = null;
      store.wrapped = null;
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
    biometric: {
      status: async () => ({ available: true, enrolled: true, ready: store.wrapped !== null }),
      enroll: async (data: string) => {
        store.wrapped = data;
      },
      retrieve: async () => {
        store.retrievals++;
        return { data: store.wrapped ?? undefined };
      },
      clear: async () => {
        store.wrapped = null;
      },
    },
  },
}));

const PASSWORD = 'correct horse battery staple';
/** Addresses the mock session currently holds (typed helper: TS narrows the mutable field to null after an assignment). */
const sessionAddresses = (): Record<string, string> | undefined =>
  (store.session as { addresses: Record<string, string> } | null)?.addresses;
// Fast KDF: these tests exercise the fingerprint gate, not the KDF cost.
const WEAK_KDF = { alg: 'argon2id' as const, m: 8, t: 1, p: 1 };

describe('fingerprint gate (Android)', () => {
  beforeEach(async () => {
    const { vault } = await createVault(TEST_MNEMONIC, PASSWORD, WEAK_KDF);
    store.vault = JSON.stringify(vault);
    store.session = null;
    store.wrapped = null;
    store.retrievals = 0;
  });

  it('is not ready until the password has been given once', async () => {
    expect(await fingerprintStatus()).toEqual({ available: true, enrolled: true, ready: false });
    await enableFingerprint(PASSWORD);
    expect(await fingerprintStatus()).toEqual({ available: true, enrolled: true, ready: true });
  });

  it('hands the Keystore the vault key, not the password or the seed', async () => {
    await enableFingerprint(PASSWORD);
    const key = fromBase64(store.wrapped!);
    expect(key.length).toBe(32);
    // The wrapped value really is the key that opens this vault.
    expect(await decryptWithKey(parseVault(store.vault!), key)).toBe(TEST_MNEMONIC);
    expect(store.wrapped).not.toContain(PASSWORD);
    expect(store.wrapped).not.toContain('abandon');
  });

  it('refuses to set up with the wrong password and stores nothing', async () => {
    await expect(enableFingerprint('not the password at all')).rejects.toThrow();
    expect(store.wrapped).toBeNull();
  });

  it('unlocks to the same address book as the password, without asking for the password', async () => {
    await enableFingerprint(PASSWORD);
    const viaPassword = await unlock(PASSWORD, { 'mainnet:dash': 2, 'mainnet:ton': 1 }, 1);
    store.session = null;
    const viaFingerprint = await unlockWithFingerprint({ 'mainnet:dash': 2, 'mainnet:ton': 1 }, 1);
    expect(viaFingerprint).toEqual(viaPassword);
    expect(sessionAddresses()).toEqual(viaPassword);
    expect(store.retrievals).toBe(1);
  });

  it('gives the signer the same seed for a send', async () => {
    await enableFingerprint(PASSWORD);
    // Reference: the seed the password unlock would produce.
    const reference = getAdapter('btc', 'mainnet', 'w5').deriveAddress(mnemonicToSeed(TEST_MNEMONIC), 0);
    const viaFingerprint = await withSeedByFingerprint(async (s) => getAdapter('btc', 'mainnet', 'w5').deriveAddress(s, 0));
    expect(viaFingerprint).toBe(reference);
  });

  it('derives more receive addresses after a fingerprint, and keeps them in the session', async () => {
    await enableFingerprint(PASSWORD);
    const book = deriveAllAddresses(mnemonicToSeed(TEST_MNEMONIC), { 'mainnet:dash': 0 }); // covers 0..LOOKAHEAD
    const from = Object.keys(book).length; // first index the book does not have yet
    const next = await moreReceiveAddressesWithFingerprint('mainnet', 'dash', from, 20, book);
    expect(next[addressKey('mainnet', 'dash', 'w5', from)]).toBeTruthy();
    expect(next[addressKey('mainnet', 'dash', 'w5', from + 19)]).toBeTruthy();
    expect(sessionAddresses()).toEqual(next);
    expect(book[addressKey('mainnet', 'dash', 'w5', from)]).toBeUndefined();
  });

  it('forgets a wrapped key that no longer opens the vault (password changed elsewhere)', async () => {
    store.wrapped = Buffer.from(new Uint8Array(32).fill(7)).toString('base64');
    await expect(unlockWithFingerprint({})).rejects.toThrow(/out of date/);
    expect(store.wrapped).toBeNull();
    // The password still opens the vault.
    expect(Object.keys(await unlock(PASSWORD, {})).length).toBeGreaterThan(0);
  });

  it('clears the wrapped key when the password changes, and on turn-off', async () => {
    await enableFingerprint(PASSWORD);
    await disableFingerprint();
    expect(store.wrapped).toBeNull();

    await enableFingerprint(PASSWORD);
    await changePassword(PASSWORD, 'another long enough password 2');
    expect(store.wrapped).toBeNull();
    expect(await fingerprintStatus()).toEqual({ available: true, enrolled: true, ready: false });
    // And the old password no longer works, while the new one does.
    await expect(unlock(PASSWORD, {})).rejects.toThrow();
    expect(Object.keys(await unlock('another long enough password 2', {})).length).toBeGreaterThan(0);
  });

  it('fails closed when no wrapped key is stored', async () => {
    await expect(unlockWithFingerprint({})).rejects.toThrow(/not set up/);
  });
});
