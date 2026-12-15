// SECURITY-REVIEW: glue between vault, seed and adapters. The seed exists only inside these functions.
import { mnemonicToSeed } from './keys';
import { wipe } from './bytes';
import { createVault, parseVault, unlockVault } from './vault';
import { getAdapter, ALL_CHAINS } from '../chains';
import { platform, SESSION_MINUTES, type AddressBook } from '../platform';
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
  // TON wallet v5 keeps one address per subwallet number, so it rotates like the UTXO chains.
  if (chain === 'ton') return tonVersion === 'w5' ? `${mode}:ton:w5:${index}` : `${mode}:ton:v4`;
  if (chain === 'btc' || chain === 'dash' || chain === 'kaspa') return `${mode}:${chain}:${index}`;
  return `${mode}:${chain}`;
}

/**
 * Derives every public address we may show: both networks, both TON wallet versions, and on UTXO chains
 * receive indexes 0..(current + LOOKAHEAD). `receiveIndex` keys are `${mode}:${chain}`.
 */
export function deriveAllAddresses(seed: Uint8Array, receiveIndex: Record<string, number> = {}): AddressBook {
  const book: AddressBook = {};
  for (const mode of ['mainnet', 'testnet'] as NetworkMode[]) {
    for (const chain of ALL_CHAINS) {
      if (chain === 'ton') {
        // v4 has a single address; v5 gets one per subwallet number, like the UTXO chains.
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
    }
  }
  return book;
}

/**
 * True when an unlocked session's address book was made by this version: it must hold the address
 * every chain shows at receive index 0 on both networks (plus TON v4). TON W5 rotation in v0.7.0
 * renamed its keys, so books kept in the browser session by older builds fail this check: the
 * session is dropped and the vault asks for the password again instead of crashing on a blank screen.
 */
export function bookIsCurrent(addresses: AddressBook): boolean {
  for (const mode of ['mainnet', 'testnet'] as NetworkMode[]) {
    for (const chain of ALL_CHAINS) {
      if (chain === 'ton' && !addresses[addressKey(mode, chain, 'v4')]) return false;
      if (!addresses[addressKey(mode, chain, 'w5', 0)]) return false;
    }
  }
  return true;
}

async function startSession(addresses: AddressBook) {
  await platform.saveSession({ until: Date.now() + SESSION_MINUTES * 60_000, addresses });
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

export async function unlock(password: string, receiveIndex: Record<string, number>): Promise<AddressBook> {
  const raw = await platform.loadVault();
  if (!raw) throw new Error('No wallet on this device');
  const { key, mnemonic } = await unlockVault(parseVault(raw), password);
  wipe(key);
  const seed = mnemonicToSeed(mnemonic);
  try {
    // Re-derived on every unlock, so a tampered cache can never change a receive address.
    const addresses = deriveAllAddresses(seed, receiveIndex);
    await startSession(addresses);
    return addresses;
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
