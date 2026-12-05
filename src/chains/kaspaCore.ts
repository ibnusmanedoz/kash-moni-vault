// SECURITY-REVIEW: Kaspa address encoding, transaction building, sighash and signing.
// Ported from the open-source OKX js-wallet-sdk Kaspa module (MIT) onto audited @noble libraries,
// and cross-checked against it in test/kaspa.test.ts.
import { blake2b } from '@noble/hashes/blake2.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { concatBytes, fromHex, toHex, utf8 } from '../core/bytes';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];

function polymod(values: number[]): bigint {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (let i = 0; i < 5; i++) if ((c0 >> BigInt(i)) & 1n) c ^= GEN[i];
  }
  return c ^ 1n;
}

function prefixData(prefix: string): number[] {
  return [...prefix].map((ch) => ch.charCodeAt(0) & 31);
}

function convertBits(data: Uint8Array | number[], from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || v >> from !== 0) throw new Error('Invalid value');
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv) !== 0) {
    throw new Error('Invalid padding');
  }
  return out;
}

/** Schnorr P2PK address (version 0) from a 32-byte x-only public key. */
export function encodeAddress(xOnlyPubkey: Uint8Array, prefix: string): string {
  if (xOnlyPubkey.length !== 32) throw new Error('Expected 32-byte x-only key');
  const payload = convertBits(concatBytes(new Uint8Array([0]), xOnlyPubkey), 8, 5, true);
  const checksum = polymod([...prefixData(prefix), 0, ...payload, 0, 0, 0, 0, 0, 0, 0, 0]);
  const csum: number[] = [];
  for (let i = 0; i < 8; i++) csum.push(Number((checksum >> BigInt(5 * (7 - i))) & 31n));
  return prefix + ':' + [...payload, ...csum].map((v) => CHARSET[v]).join('');
}

export interface DecodedAddress {
  prefix: string;
  version: number;
  payload: Uint8Array;
}

export function decodeAddress(address: string, expectedPrefix: string): DecodedAddress {
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) throw new Error('Mixed case');
  const a = address.toLowerCase();
  const parts = a.split(':');
  if (parts.length !== 2) throw new Error('Missing prefix');
  const [prefix, body] = parts;
  if (prefix !== expectedPrefix) throw new Error(`Wrong network prefix (expected ${expectedPrefix}:)`);
  const data = [...body].map((ch) => {
    const v = CHARSET.indexOf(ch);
    if (v < 0) throw new Error('Invalid character');
    return v;
  });
  if (data.length < 9) throw new Error('Too short');
  if (polymod([...prefixData(prefix), 0, ...data]) !== 0n) throw new Error('Bad checksum');
  const bytes = convertBits(data.slice(0, -8), 5, 8, false);
  const version = bytes[0];
  const payload = Uint8Array.from(bytes.slice(1));
  const expectedLen: Record<number, number> = { 0: 32, 1: 33, 8: 32 };
  if (!(version in expectedLen)) throw new Error('Unsupported address version');
  if (payload.length !== expectedLen[version]) throw new Error('Bad payload length');
  return { prefix, version, payload };
}

/** scriptPublicKey bytes (version 0 scripts) for an address. */
export function payToAddressScript(address: string, prefix: string): Uint8Array {
  const { version, payload } = decodeAddress(address, prefix);
  if (version === 0) return concatBytes(new Uint8Array([0x20]), payload, new Uint8Array([0xac]));
  if (version === 1) return concatBytes(new Uint8Array([0x21]), payload, new Uint8Array([0xab]));
  return concatBytes(new Uint8Array([0xaa, 0x20]), payload, new Uint8Array([0x87]));
}

export function addressFromPrivateKey(priv: Uint8Array, prefix: string): string {
  return encodeAddress(schnorr.getPublicKey(priv), prefix);
}

// ---------- Transactions ----------

export interface KaspaUtxo {
  txId: string; // hex
  index: number;
  amount: bigint;
  scriptPublicKey: string; // hex, version 0
}

export interface KaspaOutput {
  amount: bigint;
  scriptPublicKey: string; // hex, version 0
}

export interface KaspaTx {
  inputs: KaspaUtxo[];
  outputs: KaspaOutput[];
}

class Writer {
  private parts: Uint8Array[] = [];
  bytes(b: Uint8Array) {
    this.parts.push(b);
    return this;
  }
  u8(n: number) {
    return this.bytes(new Uint8Array([n]));
  }
  u16(n: number) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, n, true);
    return this.bytes(b);
  }
  u32(n: number) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return this.bytes(b);
  }
  u64(n: bigint) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, n, true);
    return this.bytes(b);
  }
  varBytes(b: Uint8Array) {
    return this.u64(BigInt(b.length)).bytes(b);
  }
  out() {
    return concatBytes(...this.parts);
  }
}

const SIGHASH_ALL = 0x01;
const SIG_KEY = utf8.encode('TransactionSigningHash');
const TXID_KEY = utf8.encode('TransactionID');
const hashTx = (data: Uint8Array) => blake2b(data, { dkLen: 32, key: SIG_KEY });

/** BIP143-style Kaspa sighash for SIGHASH_ALL, sequence 0, sigOpCount 1, lockTime 0, native subnetwork. */
export function sigHash(tx: KaspaTx, inputIndex: number): Uint8Array {
  const prevOuts = new Writer();
  tx.inputs.forEach((i) => prevOuts.bytes(fromHex(i.txId)).u32(i.index));
  const sequences = new Writer();
  tx.inputs.forEach(() => sequences.u64(0n));
  const sigOps = new Writer();
  tx.inputs.forEach(() => sigOps.u8(1));
  const outs = new Writer();
  tx.outputs.forEach((o) => outs.u64(o.amount).u16(0).varBytes(fromHex(o.scriptPublicKey)));

  const input = tx.inputs[inputIndex];
  const w = new Writer()
    .u16(0) // tx version
    .bytes(hashTx(prevOuts.out()))
    .bytes(hashTx(sequences.out()))
    .bytes(hashTx(sigOps.out()))
    .bytes(fromHex(input.txId))
    .u32(input.index)
    .u16(0) // utxo script version
    .varBytes(fromHex(input.scriptPublicKey))
    .u64(input.amount)
    .u64(0n) // sequence
    .u8(1) // sigOpCount
    .bytes(hashTx(outs.out()))
    .u64(0n) // lockTime
    .bytes(new Uint8Array(20)) // subnetwork id (native)
    .u64(0n) // gas
    .bytes(new Uint8Array(32)) // payload hash (empty)
    .u8(SIGHASH_ALL);
  return hashTx(w.out());
}

/** Signs every input with the key that owns it (keyFor returns the private key for input i). */
export function signTxWith(tx: KaspaTx, keyFor: (inputIndex: number) => Uint8Array): string[] {
  return tx.inputs.map((_, i) => {
    const sig = schnorr.sign(sigHash(tx, i), keyFor(i));
    return toHex(concatBytes(new Uint8Array([0x41]), sig, new Uint8Array([SIGHASH_ALL])));
  });
}

export function signTx(tx: KaspaTx, priv: Uint8Array): string[] {
  return signTxWith(tx, () => priv);
}

export function txId(tx: KaspaTx): string {
  const w = new Writer().u16(0).u64(BigInt(tx.inputs.length));
  tx.inputs.forEach((i) => w.bytes(fromHex(i.txId)).u32(i.index).varBytes(new Uint8Array()).u64(0n));
  w.u64(BigInt(tx.outputs.length));
  tx.outputs.forEach((o) => w.u64(o.amount).u16(0).varBytes(fromHex(o.scriptPublicKey)));
  w.u64(0n).bytes(new Uint8Array(20)).u64(0n).varBytes(new Uint8Array());
  return toHex(blake2b(w.out(), { dkLen: 32, key: TXID_KEY }));
}

/** JSON body for POST /transactions. Amounts are written as exact integers (no float rounding). */
export function submitBody(tx: KaspaTx, signatureScripts: string[]): string {
  const inputs = tx.inputs
    .map(
      (i, n) =>
        `{"previousOutpoint":{"transactionId":"${i.txId}","index":${i.index}},"signatureScript":"${signatureScripts[n]}","sequence":0,"sigOpCount":1}`,
    )
    .join(',');
  const outputs = tx.outputs
    .map((o) => `{"amount":${o.amount.toString()},"scriptPublicKey":{"version":0,"scriptPublicKey":"${o.scriptPublicKey}"}}`)
    .join(',');
  return `{"transaction":{"version":0,"inputs":[${inputs}],"outputs":[${outputs}],"lockTime":0,"subnetworkId":"0000000000000000000000000000000000000000"},"allowOrphan":false}`;
}

// ---------- Mass and fee (KIP-9) ----------

export const STORAGE_MASS_C = 10n ** 12n;
export const MAX_STANDARD_MASS = 100_000n;
export const MIN_CHANGE = 20_000_000n; // 0.2 KAS: smaller change is added to the fee to keep storage mass low

export function computeMass(nInputs: number, outputs: KaspaOutput[]): bigint {
  const base = 2 + 8 + 8 + 8 + 20 + 8 + 8 + 32; // version, counts, locktime, subnet, gas, payload
  const inputSize = 32 + 4 + 8 + 66 + 8 + 1;
  let size = base + nInputs * inputSize;
  let spkMass = 0;
  for (const o of outputs) {
    const spk = o.scriptPublicKey.length / 2;
    size += 8 + 2 + 8 + spk;
    spkMass += (2 + spk) * 10;
  }
  return BigInt(size + spkMass + nInputs * 1000);
}

export function storageMass(inputs: bigint[], outputs: bigint[]): bigint {
  const harmonicOuts = outputs.reduce((s, o) => s + STORAGE_MASS_C / o, 0n);
  const sumIn = inputs.reduce((s, v) => s + v, 0n);
  const n = BigInt(inputs.length);
  const arithmeticIns = (n * n * STORAGE_MASS_C) / sumIn;
  return harmonicOuts > arithmeticIns ? harmonicOuts - arithmeticIns : 0n;
}

export interface BuildResult {
  tx: KaspaTx;
  fee: bigint;
  mass: bigint;
  changeDropped: bigint;
}

/** Largest-first coin selection with change back to `changeScript`. */
export function buildTransfer(
  utxos: KaspaUtxo[],
  toScript: string,
  amount: bigint,
  changeScript: string,
  feerate: number,
): BuildResult {
  if (amount <= 0n) throw new Error('Amount must be greater than zero');
  const sorted = [...utxos].sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
  const rate = BigInt(Math.max(1, Math.ceil(feerate)));
  const picked: KaspaUtxo[] = [];
  let total = 0n;
  for (const u of sorted) {
    picked.push(u);
    total += u.amount;
    if (picked.length > 80) break;
    for (const withChange of [true, false]) {
      const outputs: KaspaOutput[] = [{ amount, scriptPublicKey: toScript }];
      if (withChange) outputs.push({ amount: 1n, scriptPublicKey: changeScript });
      const compute = computeMass(picked.length, outputs);
      const fee = compute * rate;
      if (total < amount + fee) continue;
      const change = total - amount - fee;
      if (withChange && change >= MIN_CHANGE) {
        outputs[1].amount = change;
        const mass = maxBig(compute, storageMass(picked.map((p) => p.amount), outputs.map((o) => o.amount)));
        const realFee = mass * rate;
        const realChange = total - amount - realFee;
        if (realChange < MIN_CHANGE) continue;
        outputs[1].amount = realChange;
        checkMass(mass);
        return { tx: { inputs: picked, outputs }, fee: realFee, mass, changeDropped: 0n };
      }
      if (!withChange) {
        const mass = maxBig(compute, storageMass(picked.map((p) => p.amount), [amount]));
        const minFee = mass * rate;
        if (total < amount + minFee) continue;
        checkMass(mass);
        const actualFee = total - amount;
        return { tx: { inputs: picked, outputs }, fee: actualFee, mass, changeDropped: actualFee - minFee };
      }
    }
  }
  throw new Error('Not enough KAS to cover the amount and network fee');
}

function maxBig(a: bigint, b: bigint) {
  return a > b ? a : b;
}

function checkMass(mass: bigint) {
  if (mass > MAX_STANDARD_MASS) {
    throw new Error('Amount too small for Kaspa storage-mass rules. Send at least about 0.2 KAS.');
  }
}

/** Max: spends all coins (up to 80, largest first) into one output; the fee comes out of the amount. */
export function buildSweep(utxos: KaspaUtxo[], toScript: string, feerate: number): BuildResult {
  const picked = [...utxos].sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0)).slice(0, 80);
  if (!picked.length) throw new Error('No KAS to send');
  const rate = BigInt(Math.max(1, Math.ceil(feerate)));
  const total = picked.reduce((s, u) => s + u.amount, 0n);
  const outputs: KaspaOutput[] = [{ amount: 1n, scriptPublicKey: toScript }];
  let fee = computeMass(picked.length, outputs) * rate;
  let amount = total - fee;
  if (amount <= 0n) throw new Error('Not enough KAS to cover the network fee');
  const mass = maxBig(computeMass(picked.length, outputs), storageMass(picked.map((p) => p.amount), [amount]));
  fee = mass * rate;
  amount = total - fee;
  if (amount <= 0n) throw new Error('Not enough KAS to cover the network fee');
  checkMass(mass);
  outputs[0].amount = amount;
  return { tx: { inputs: picked, outputs }, fee, mass, changeDropped: 0n };
}
