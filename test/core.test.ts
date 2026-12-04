import { describe, expect, it } from 'vitest';
import { HDKey } from '@scure/bip32';
import { ed25519 } from '@noble/curves/ed25519.js';
import { deriveEd25519, deriveSecp256k1, isValidMnemonic, mnemonicToSeed, newMnemonic } from '../src/core/keys';
import { fromHex, toHex } from '../src/core/bytes';
import { createVault, decryptWithKey, unlockVault, type KdfParams } from '../src/core/vault';
import { TEST_MNEMONIC, REF } from './fixtures';

// Expected values below were computed with Python hashlib + bip_utils (an independent implementation),
// and match the published BIP-39 / BIP-32 / BIP-84 test vectors.

describe('BIP39', () => {
  it('official vector: abandon x11 about, passphrase TREZOR', () => {
    expect(toHex(mnemonicToSeed(TEST_MNEMONIC, 'TREZOR'))).toBe(REF.seedTrezor);
  });
  it('seed without passphrase', () => {
    expect(toHex(mnemonicToSeed(TEST_MNEMONIC))).toBe(REF.seed);
  });
  it('generates valid 12 and 24 word phrases', () => {
    expect(newMnemonic(24).split(' ')).toHaveLength(24);
    expect(newMnemonic(12).split(' ')).toHaveLength(12);
    expect(isValidMnemonic(newMnemonic(24))).toBe(true);
  });
  it('rejects a bad checksum', () => {
    expect(isValidMnemonic(TEST_MNEMONIC.replace(/about$/, 'abandon'))).toBe(false);
  });
  it('normalises spacing and case', () => {
    expect(isValidMnemonic('  ' + TEST_MNEMONIC.toUpperCase().replace(/ /g, '   ') + ' ')).toBe(true);
  });
});

describe('BIP32 official test vector 1', () => {
  const seed = fromHex('000102030405060708090a0b0c0d0e0f');
  it('m', () => {
    expect(HDKey.fromMasterSeed(seed).privateExtendedKey).toBe(REF.bip32v1m);
  });
  it("m/0'", () => {
    expect(HDKey.fromMasterSeed(seed).derive("m/0'").privateExtendedKey).toBe(REF.bip32v1m0h);
  });
});

describe('derivation used by chains', () => {
  const seed = mnemonicToSeed(TEST_MNEMONIC);
  it("kaspa m/44'/111111'/0'/0/0 private key", () => {
    expect(toHex(deriveSecp256k1(seed, "m/44'/111111'/0'/0/0"))).toBe(REF.kaspaPriv);
  });
  it("TON SLIP-10 ed25519 m/44'/607'/0'", () => {
    const k = deriveEd25519(seed, "m/44'/607'/0'");
    expect(toHex(k)).toBe(REF.tonPriv);
    expect(toHex(ed25519.getPublicKey(k))).toBe(REF.tonPub);
  });
  it('ed25519 refuses non-hardened paths', () => {
    expect(() => deriveEd25519(seed, "m/44'/607'/0")).toThrow();
  });
});

describe('vault', () => {
  const fast: KdfParams = { alg: 'argon2id', m: 1024, t: 1, p: 1 }; // tiny params for test speed only
  it('round-trips and rejects wrong password', async () => {
    const { vault, key } = await createVault(TEST_MNEMONIC, 'correct horse battery', fast);
    expect(await decryptWithKey(vault, key)).toBe(TEST_MNEMONIC);
    const ok = await unlockVault(vault, 'correct horse battery');
    expect(ok.mnemonic).toBe(TEST_MNEMONIC);
    await expect(unlockVault(vault, 'wrong password here')).rejects.toThrow('Wrong password');
  });
  it('detects tampered ciphertext', async () => {
    const { vault, key } = await createVault(TEST_MNEMONIC, 'correct horse battery', fast);
    const bytes = Uint8Array.from(atob(vault.ct), (c) => c.charCodeAt(0));
    bytes[0] ^= 1;
    const tampered = { ...vault, ct: btoa(String.fromCharCode(...bytes)) };
    await expect(decryptWithKey(tampered, key)).rejects.toThrow();
  });
  it('detects tampered KDF parameters (bound as AAD)', async () => {
    const { vault, key } = await createVault(TEST_MNEMONIC, 'correct horse battery', fast);
    await expect(decryptWithKey({ ...vault, kdf: { ...vault.kdf, t: 2 } }, key)).rejects.toThrow();
  });
  it('refuses short passwords', async () => {
    await expect(createVault(TEST_MNEMONIC, 'short', fast)).rejects.toThrow();
  });
  it('vault JSON never contains the phrase', async () => {
    const { vault } = await createVault(TEST_MNEMONIC, 'correct horse battery', fast);
    expect(JSON.stringify(vault)).not.toContain('abandon');
  });
});
