// SECURITY-REVIEW: glue between vault, seed and adapters. The seed exists only inside these functions.
import { mnemonicToSeed } from './keys';
import { fromBase64, toBase64, wipe } from './bytes';
import { createVault, decryptWithKey, parseVault, unlockVault } from './vault';
import { getAdapter, ALL_CHAINS } from '../chains';
import { platform, type AddressBook, type BiometricInfo } from '../platform';
import { loadPrefs } from './prefs';
import type { ChainId, NetworkMode, TonWalletVersion } from './types';

/** Addresses derived beyond the current receive index, so "New address" works without the password. */
export const LOOKAHEAD = 10;

/** Addresses one "Get more addresses" tap derives, so the password is rarely needed. */
export const ADDRESS_BATCH = 20;

/**
 * TON asks the network about every address it scans, so one password entry makes fewer there.
 */
export const TON_ADDRESS_BATCH = 5;

/** How many addresses one password entry derives on this chain. */
export function addressBatch(chain: ChainId): number {
  return chain === 'ton' ? TON_ADDRESS_BATCH : ADDRESS_BATCH;
}

/** Highest receive index we index into prefs; keeps a runaway counter from growing without bound. */
export const MAX_RECEIVE_INDEX = 9999;

export function addressKey(mode: NetworkMode, chain: ChainId, tonVersion: TonWalletVersion, index = 0): string {
  // TON wallet v5 index i is its own account (own key, subwallet 0), so it rotates like the UTXO chains.
  if (chain === 'ton') return tonVersion === 'w5' ? `${mode}:ton:w5:${index}` : `${mode}:ton:v4`;
  if (chain === 'btc' || chain === 'dash' || chain === 'kaspa') return `${mode}:${chain}:${index}`;
  return `${mode}:${chain}`;
}

/**
 * TON subwallet addresses handed out by v0.7.0/v0.7.1 (same key, different subwallet number). They
 * are linked to each other on-chain, so they are not offered any more, only kept spendable.
 */
export function tonLegacyKey(mode: NetworkMode, subwallet: number): string {
  return `${mode}:ton:legacy:${subwallet}`;
}

/** Upper bound for the legacy count, so a tampered prefs file cannot flood TON requests. */
export const MAX_TON_LEGACY = 50;

/**
 * Derives every public address we may show: both networks, both TON wallet versions, receive indexes
 * 0..(current + LOOKAHEAD) on every chain that rotates, and the `tonLegacy` old TON subwallet
 * addresses (mainnet only) so earlier payments stay spendable. `receiveIndex` keys are `${mode}:${chain}`.
 */
export function deriveAllAddresses(
  seed: Uint8Array,
  receiveIndex: Record<string, number> = {},
  tonLegacy = 0,
): AddressBook {
  const book: AddressBook = {};
  for (const mode of ['mainnet', 'testnet'] as NetworkMode[]) {
    for (const chain of ALL_CHAINS) {
      if (chain === 'ton') {
        // v4 has a single address; v5 gets one per account number, like the UTXO chains.
        book[addressKey(mode, chain, 'v4')] = getAdapter(chain, mode, 'v4').deriveAddress(seed);
      }
      const adapter = getAdapter(chain, mode, 'w5');
      if (adapter.multiAddress && adapter.deriveAddresses) {
        const top = (receiveIndex[`${mode}:${chain}`] ?? 0) + LOOKAHEAD;
        const indexes = Array.from({ length: top + 1 }, (_, i) => i);
        adapter.deriveAddresses(seed, indexes).forEach((a, i) => (book[addressKey(mode, chain, 'w5', i)] = a));
      } else {
        book[addressKey(mode, chain, 'w5')] = adapter.deriveAddress(seed);
      }
      if (chain === 'ton' && mode === 'mainnet' && adapter.deriveLegacyAddresses && tonLegacy > 0) {
        const n = Math.min(Math.floor(tonLegacy), MAX_TON_LEGACY);
        const numbers = Array.from({ length: n }, (_, i) => i + 1);
        adapter.deriveLegacyAddresses(seed, numbers).forEach((a, i) => (book[tonLegacyKey(mode, numbers[i])] = a));
      }
    }
  }
  return book;
}

/**
 * Bumped whenever the same book key starts meaning a different address. Sessions saved by an older
 * build carry another number and are dropped, so a stale book can never be shown as if it were current.
 * 2 = v0.7.2: TON W5 index i became TON account i (own key) instead of a subwallet of account 0.
 */
export const BOOK_VERSION = 2;

/**
 * The session lives as long as the idle auto-lock the user chose in Settings (platform default when unset).
 * Only public addresses go in; the seed never does.
 */
async function startSession(addresses: AddressBook) {
  const minutes = loadPrefs().lockAfter;
  await platform.saveSession({ until: Date.now() + minutes * 60_000, v: BOOK_VERSION, addresses });
}

function checkRange(fromIndex: number, count: number) {
  if (!Number.isInteger(fromIndex) || fromIndex < 0 || fromIndex > MAX_RECEIVE_INDEX) throw new Error('Bad address index');
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('Bad address count');
  if (fromIndex + count - 1 > MAX_RECEIVE_INDEX) throw new Error('Bad address count');
}

/** Copies the book and adds addresses for indexes `fromIndex..fromIndex + list.length - 1`. */
export function addToBook(
  book: AddressBook,
  mode: NetworkMode,
  chain: ChainId,
  fromIndex: number,
  list: readonly string[],
): AddressBook {
  const next: AddressBook = { ...book };
  list.forEach((address, i) => (next[addressKey(mode, chain, 'w5', fromIndex + i)] = address));
  return next;
}

/**
 * SECURITY-REVIEW: derives UTXO receive addresses past the unlock-time lookahead, on demand.
 * The seed is only ever inside withSeed() and is wiped when it returns.
 */
export function deriveReceiveRange(
  seed: Uint8Array,
  mode: NetworkMode,
  chain: ChainId,
  fromIndex: number,
  count: number,
): string[] {
  const adapter = getAdapter(chain, mode, 'w5');
  if (!adapter.multiAddress || !adapter.deriveAddresses) throw new Error('This chain uses one permanent address');
  checkRange(fromIndex, count);
  return adapter.deriveAddresses(seed, Array.from({ length: count }, (_, i) => fromIndex + i));
}

/**
 * "Change address now": derives `count` fresh receive addresses starting at `fromIndex` and keeps them
 * in the unlocked session, so later taps need no password. Requires the password because the addresses
 * must come from the seed, never from storage.
 */
export async function moreReceiveAddresses(
  password: string,
  mode: NetworkMode,
  chain: ChainId,
  fromIndex: number,
  count: number,
  book: AddressBook,
): Promise<AddressBook> {
  return withSeed(password, async (seed) => {
    const next = addToBook(book, mode, chain, fromIndex, deriveReceiveRange(seed, mode, chain, fromIndex, count));
    await startSession(next);
    return next;
  });
}

/** Android fingerprint version of moreReceiveAddresses(): asks for a fingerprint instead of the password. */
export async function moreReceiveAddressesWithFingerprint(
  mode: NetworkMode,
  chain: ChainId,
  fromIndex: number,
  count: number,
  book: AddressBook,
): Promise<AddressBook> {
  return withSeedByFingerprint(async (seed) => {
    const next = addToBook(book, mode, chain, fromIndex, deriveReceiveRange(seed, mode, chain, fromIndex, count));
    await startSession(next);
    return next;
  });
}

export async function createWallet(mnemonic: string, password: string): Promise<AddressBook> {
  const { vault, key } = await createVault(mnemonic, password);
  wipe(key);
  const seed = mnemonicToSeed(mnemonic);
  try {
    const addresses = deriveAllAddresses(seed);
    await platform.saveVault(JSON.stringify(vault));
    await startSession(addresses);
    return addresses;
  } finally {
    wipe(seed);
  }
}

/** Derives the full book from the mnemonic, saves the session and returns it. The seed is wiped here. */
async function openSessionOf(mnemonic: string, receiveIndex: Record<string, number>, tonLegacy: number): Promise<AddressBook> {
  const seed = mnemonicToSeed(mnemonic);
  try {
    // Re-derived on every unlock, so a tampered cache can never change a receive address.
    const addresses = deriveAllAddresses(seed, receiveIndex, tonLegacy);
    await startSession(addresses);
    return addresses;
  } finally {
    wipe(seed);
  }
}

export async function unlock(
  password: string,
  receiveIndex: Record<string, number>,
  tonLegacy = 0,
): Promise<AddressBook> {
  const raw = await platform.loadVault();
  if (!raw) throw new Error('No wallet on this device');
  const { key, mnemonic } = await unlockVault(parseVault(raw), password);
  wipe(key);
  return openSessionOf(mnemonic, receiveIndex, tonLegacy);
}

// ---------- Fingerprint gate (Android only) ----------
// SECURITY-REVIEW: the vault key (Argon2id output) is wrapped by an AES-GCM key in the Android Keystore that
// needs a fresh fingerprint match for every use. Nothing here touches the seed: the released key decrypts
// the vault exactly like the password-derived key does.

/** Whether fingerprint unlock/signing can be used, and whether it is set up. */
export async function fingerprintStatus(): Promise<BiometricInfo> {
  const bio = platform.biometric;
  if (!bio) return { available: false, enrolled: false, ready: false };
  try {
    return await bio.status();
  } catch {
    return { available: false, enrolled: false, ready: false };
  }
}

/** Turns fingerprint unlock + fingerprint signing on. Needs the password once, to validate it and get the vault key. */
export async function enableFingerprint(password: string): Promise<void> {
  const bio = platform.biometric;
  if (!bio) throw new Error('Fingerprint unlock is only available in the Android app');
  const raw = await platform.loadVault();
  if (!raw) throw new Error('No wallet on this device');
  const { key } = await unlockVault(parseVault(raw), password);
  try {
    await bio.enroll(toBase64(key));
  } finally {
    wipe(key);
  }
}

/** Forgets the fingerprint-wrapped vault key. The password keeps working. */
export async function disableFingerprint(): Promise<void> {
  try {
    await platform.biometric?.clear();
  } catch {
    /* not set up */
  }
}

/** The vault key, released by the Keystore only after a fingerprint prompt. Caller must wipe() it. */
async function fingerprintKey(): Promise<Uint8Array> {
  const bio = platform.biometric;
  if (!bio) throw new Error('Fingerprint unlock is only available in the Android app');
  const r = await bio.retrieve();
  if (!r.data) throw new Error('Fingerprint unlock is not set up');
  return fromBase64(r.data);
}

async function mnemonicWithFingerprint(): Promise<string> {
  const raw = await platform.loadVault();
  if (!raw) throw new Error('No wallet on this device');
  const key = await fingerprintKey();
  try {
    return await decryptWithKey(parseVault(raw), key);
  } catch {
    // The stored key no longer opens this vault: forget it and fall back to the password for good.
    await disableFingerprint();
    throw new Error('Fingerprint unlock is out of date. Unlock with your password, then turn fingerprint on again in Settings.');
  } finally {
    wipe(key);
  }
}

/** Fingerprint login: same result as unlock(), without typing the password. */
export async function unlockWithFingerprint(
  receiveIndex: Record<string, number>,
  tonLegacy = 0,
): Promise<AddressBook> {
  const mnemonic = await mnemonicWithFingerprint();
  return openSessionOf(mnemonic, receiveIndex, tonLegacy);
}

/** Runs fn with the seed after a fingerprint prompt (Android). The seed is wiped afterwards. */
export async function withSeedByFingerprint<T>(fn: (seed: Uint8Array) => Promise<T>): Promise<T> {
  const mnemonic = await mnemonicWithFingerprint();
  const seed = mnemonicToSeed(mnemonic);
  try {
    return await fn(seed);
  } finally {
    wipe(seed);
  }
}

/** Runs fn with the seed, requiring the password again. The seed is wiped afterwards. */
export async function withSeed<T>(password: string, fn: (seed: Uint8Array) => Promise<T>): Promise<T> {
  const raw = await platform.loadVault();
  if (!raw) throw new Error('No wallet on this device');
  const { key, mnemonic } = await unlockVault(parseVault(raw), password);
  wipe(key);
  const seed = mnemonicToSeed(mnemonic);
  try {
    return await fn(seed);
  } finally {
    wipe(seed);
  }
}

export async function revealMnemonic(password: string): Promise<string> {
  const raw = await platform.loadVault();
  if (!raw) throw new Error('No wallet on this device');
  const { key, mnemonic } = await unlockVault(parseVault(raw), password);
  wipe(key);
  return mnemonic;
}

export async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  const mnemonic = await revealMnemonic(oldPassword);
  const { vault, key } = await createVault(mnemonic, newPassword);
  wipe(key);
  await platform.saveVault(JSON.stringify(vault));
  // The vault has a new key, so the fingerprint-wrapped old key (if any) is now useless.
  await disableFingerprint();
}

export async function extendSession(addresses: AddressBook) {
  await startSession(addresses);
}

export async function lock() {
  await platform.clearSession();
}

export async function resetWallet() {
  await platform.clearSession();
  await platform.clearVault();
}
