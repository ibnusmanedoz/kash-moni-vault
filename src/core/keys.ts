// SECURITY-REVIEW: seed phrase handling and key derivation.
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8, wipe } from './bytes';

export function newMnemonic(words: 12 | 24 = 24): string {
  return generateMnemonic(wordlist, words === 24 ? 256 : 128);
}

export function normalizeMnemonic(m: string): string {
  return m.trim().toLowerCase().split(/\s+/).join(' ');
}

export function isValidMnemonic(m: string): boolean {
  return validateMnemonic(normalizeMnemonic(m), wordlist);
}

/** BIP39 seed (64 bytes). Caller must wipe() it after use. */
export function mnemonicToSeed(m: string, passphrase = ''): Uint8Array {
  return mnemonicToSeedSync(normalizeMnemonic(m), passphrase);
}

/** BIP32 secp256k1 derivation. Returns a 32-byte private key; caller must wipe() it. */
export function deriveSecp256k1(seed: Uint8Array, path: string): Uint8Array {
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(path);
  if (!child.privateKey) throw new Error('Derivation failed');
  const key = new Uint8Array(child.privateKey);
  child.wipePrivateData();
  root.wipePrivateData();
  return key;
}

/**
 * Derives many children of one parent path (e.g. receive indexes 0..n) without re-deriving the parent.
 * Calls fn with each child private key, then wipes it.
 */
export function forEachChildKey(seed: Uint8Array, parentPath: string, indexes: number[], fn: (index: number, priv: Uint8Array) => void): void {
  const root = HDKey.fromMasterSeed(seed);
  const parent = root.derive(parentPath);
  try {
    for (const i of indexes) {
      const child = parent.deriveChild(i);
      const key = new Uint8Array(child.privateKey!);
      try {
        fn(i, key);
      } finally {
        wipe(key);
        child.wipePrivateData();
      }
    }
  } finally {
    parent.wipePrivateData();
    root.wipePrivateData();
  }
}

/**
 * SLIP-10 ed25519 derivation (hardened indexes only), used for TON.
 * Returns the 32-byte private seed; caller must wipe() it.
 */
export function deriveEd25519(seed: Uint8Array, path: string): Uint8Array {
  const segments = parsePath(path);
  let I = hmac(sha512, utf8.encode('ed25519 seed'), seed);
  let key = I.slice(0, 32);
  let chain = I.slice(32);
  wipe(I);
  for (const index of segments) {
    if (index < 0x80000000) throw new Error('ed25519 supports hardened derivation only');
    const data = concatBytes(new Uint8Array([0]), key, ser32(index));
    I = hmac(sha512, chain, data);
    wipe(data, key, chain);
    key = I.slice(0, 32);
    chain = I.slice(32);
    wipe(I);
  }
  wipe(chain);
  return key;
}

function ser32(i: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, i >>> 0, false);
  return b;
}

export function parsePath(path: string): number[] {
  const parts = path.split('/');
  if (parts[0] !== 'm') throw new Error('Path must start with m');
  return parts.slice(1).map((p) => {
    const hardened = p.endsWith("'") || p.endsWith('h');
    const n = parseInt(hardened ? p.slice(0, -1) : p, 10);
    if (!Number.isInteger(n) || n < 0 || n >= 0x80000000) throw new Error('Bad path segment');
    return hardened ? n + 0x80000000 : n;
  });
}
