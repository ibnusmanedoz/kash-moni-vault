import { describe, expect, it } from 'vitest';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { fromHex, toHex } from '../src/core/bytes';
import { deriveSecp256k1, mnemonicToSeed } from '../src/core/keys';
import { PATHS } from '../src/core/networks';
import {
  decodeTronAddress,
  encodeRaw,
  encodeTronAddress,
  isTronAddress,
  readTrc20Transfer,
  signRaw,
  trc20TransferData,
  tronAddressFromPrivateKey,
  txIdOf,
  type TronRawTx,
} from '../src/chains/tronCore';
import { REF, TEST_MNEMONIC } from './fixtures';
import ref from './tron-tronweb-reference.json';

// ref = transactions encoded by TronWeb 6.5.2 (independent implementation).

describe('tron address', () => {
  it('matches bip_utils for the test phrase', () => {
    const priv = deriveSecp256k1(mnemonicToSeed(TEST_MNEMONIC), PATHS.tron);
    expect(toHex(priv)).toBe(REF.tronPriv);
    expect(tronAddressFromPrivateKey(priv)).toBe(REF.tron);
    expect(toHex(decodeTronAddress(REF.tron))).toBe(ref.owner);
  });
  it('validates checksum and prefix', () => {
    expect(isTronAddress(REF.tron)).toBe(true);
    expect(isTronAddress(REF.tron.slice(0, -1) + (REF.tron.endsWith('H') ? 'J' : 'H'))).toBe(false);
    expect(isTronAddress(REF.btc)).toBe(false);
    expect(isTronAddress(REF.evm)).toBe(false);
  });
});

const base = {
  refBlockBytes: fromHex(ref.base.ref_block_bytes),
  refBlockHash: fromHex(ref.base.ref_block_hash),
  expiration: BigInt(ref.base.expiration),
  timestamp: BigInt(ref.base.timestamp),
};

describe('tron transaction encoding matches TronWeb', () => {
  it('TRX transfer: raw bytes and txID', () => {
    const tx: TronRawTx = { ...base, contract: { kind: 'transfer', owner: fromHex(ref.owner), to: fromHex(ref.to), amount: 1234567n } };
    const raw = encodeRaw(tx);
    expect(toHex(raw)).toBe(ref.trx.rawHex.toLowerCase());
    expect(toHex(txIdOf(raw))).toBe(ref.trx.txid);
  });
  it('USDT (TRC-20) transfer: raw bytes and txID', () => {
    const data = trc20TransferData(fromHex(ref.to), 25_000_000n);
    const tx: TronRawTx = {
      ...base,
      feeLimit: 30_000_000n,
      contract: { kind: 'trigger', owner: fromHex(ref.owner), contractAddress: fromHex(ref.usdt), data },
    };
    const raw = encodeRaw(tx);
    expect(toHex(raw)).toBe(ref.trc.rawHex.toLowerCase());
    expect(toHex(txIdOf(raw))).toBe(ref.trc.txid);
    const back = readTrc20Transfer(data);
    expect(encodeTronAddress(back.to)).toBe(encodeTronAddress(fromHex(ref.to)));
    expect(back.amount).toBe(25_000_000n);
  });
  it('signature recovers to the sender', () => {
    const priv = fromHex(REF.tronPriv);
    const raw = fromHex(ref.trx.rawHex);
    const sig = signRaw(raw, priv);
    expect(sig.length).toBe(65);
    expect([27, 28]).toContain(sig[64]);
    const s = secp256k1.Signature.fromBytes(sig.slice(0, 64), 'compact').addRecoveryBit(sig[64] - 27);
    const pub = s.recoverPublicKey(txIdOf(raw)).toBytes(false);
    expect(toHex(pub)).toBe(toHex(secp256k1.getPublicKey(priv, false)));
  });
  it('rejects malformed transfer data', () => {
    expect(() => readTrc20Transfer(new Uint8Array(10))).toThrow();
  });
});
