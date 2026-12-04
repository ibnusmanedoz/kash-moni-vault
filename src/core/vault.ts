// SECURITY-REVIEW: password-based encryption of the seed phrase.
// Argon2id (password -> 256-bit key) + AES-256-GCM (WebCrypto). Header is bound as AAD.
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { fromBase64, toBase64, utf8, wipe } from './bytes';

export interface KdfParams {
  alg: 'argon2id';
  m: number; // memory in KiB
  t: number; // passes
  p: number; // parallelism
}

export interface VaultFile {
  v: 1;
  kdf: KdfParams;
  salt: string; // base64
  iv: string; // base64
  ct: string; // base64 (ciphertext + GCM tag)
}

export const DEFAULT_KDF: KdfParams = { alg: 'argon2id', m: 65536, t: 3, p: 1 };
export const MIN_PASSWORD_LENGTH = 12;

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

function aad(v: Pick<VaultFile, 'v' | 'kdf' | 'salt'>): Uint8Array {
  return utf8.encode(JSON.stringify({ v: v.v, kdf: v.kdf, salt: v.salt }));
}

async function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Derives the 32-byte vault key from a password. Caller must wipe() it when done. */
export async function deriveVaultKey(password: string, kdf: KdfParams, salt: Uint8Array): Promise<Uint8Array> {
  if (kdf.alg !== 'argon2id') throw new Error('Unsupported KDF');
  const pw = utf8.encode(password);
  try {
    return await argon2idAsync(pw, salt, { m: kdf.m, t: kdf.t, p: kdf.p, dkLen: 32, asyncTick: 25 });
  } finally {
    wipe(pw);
  }
}

export function checkPasswordStrength(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  return null;
}

/** Encrypts the mnemonic. Returns the vault file and the derived key (for the unlocked session). */
export async function createVault(
  mnemonic: string,
  password: string,
  kdf: KdfParams = DEFAULT_KDF,
): Promise<{ vault: VaultFile; key: Uint8Array }> {
  const weak = checkPasswordStrength(password);
  if (weak) throw new Error(weak);
  const salt = randomBytes(16);
  const key = await deriveVaultKey(password, kdf, salt);
  const vault = await encryptWithKey(mnemonic, key, kdf, salt);
  return { vault, key };
}

export async function encryptWithKey(
  mnemonic: string,
  key: Uint8Array,
  kdf: KdfParams,
  salt: Uint8Array,
): Promise<VaultFile> {
  const iv = randomBytes(12);
  const header = { v: 1 as const, kdf, salt: toBase64(salt) };
  const plain = utf8.encode(mnemonic);
  try {
    const ck = await importAesKey(key);
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad(header) as BufferSource }, ck, plain as BufferSource),
    );
    return { ...header, iv: toBase64(iv), ct: toBase64(ct) };
  } finally {
    wipe(plain);
  }
}

/** Decrypts with an already-derived key. Throws on wrong key or tampered file. */
export async function decryptWithKey(vault: VaultFile, key: Uint8Array): Promise<string> {
  if (vault.v !== 1) throw new Error('Unsupported vault version');
  const ck = await importAesKey(key);
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64(vault.iv) as BufferSource, additionalData: aad(vault) as BufferSource },
        ck,
        fromBase64(vault.ct) as BufferSource,
      ),
    );
  } catch {
    throw new Error('Wrong password or damaged vault');
  }
  const m = utf8.decode(plain);
  wipe(plain);
  return m;
}

/** Password -> key -> mnemonic check. Returns the key for the session; caller owns it. */
export async function unlockVault(vault: VaultFile, password: string): Promise<{ key: Uint8Array; mnemonic: string }> {
  const key = await deriveVaultKey(password, vault.kdf, fromBase64(vault.salt));
  try {
    const mnemonic = await decryptWithKey(vault, key);
    return { key, mnemonic };
  } catch (e) {
    wipe(key);
    throw e;
  }
}

export function parseVault(json: string): VaultFile {
  const v = JSON.parse(json);
  if (v?.v !== 1 || v?.kdf?.alg !== 'argon2id' || typeof v.ct !== 'string') throw new Error('Not a valid vault');
  return v as VaultFile;
}
