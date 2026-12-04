// SECURITY-REVIEW: glue between vault, seed and adapters. The seed exists only inside these functions.
import { mnemonicToSeed } from './keys';
import { wipe } from './bytes';
import { createVault, parseVault, unlockVault } from './vault';
import { getAdapter, ALL_CHAINS } from '../chains';
import { platform, SESSION_MINUTES, type AddressBook } from '../platform';
import type { ChainId, NetworkMode, TonWalletVersion } from './types';

/** Addresses derived beyond the current receive index, so "New address" works without the password. */
export const LOOKAHEAD = 10;

export function addressKey(mode: NetworkMode, chain: ChainId, tonVersion: TonWalletVersion, index = 0): string {
  if (chain === 'ton') return `${mode}:ton:${tonVersion}`;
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
        for (const v of ['w5', 'v4'] as TonWalletVersion[]) book[addressKey(mode, chain, v)] = getAdapter(chain, mode, v).deriveAddress(seed);
        continue;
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

async function startSession(addresses: AddressBook) {
  await platform.saveSession({ until: Date.now() + SESSION_MINUTES * 60_000, addresses });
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
