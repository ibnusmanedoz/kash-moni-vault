// SECURITY-REVIEW: Tron addresses, local transaction building (protobuf), txID and signing.
// Transactions are built here, never accepted pre-built from an API, so a hostile node cannot
// change the recipient or amount. Cross-checked against TronWeb's encoder in test/tron.test.ts.
import { createBase58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { concatBytes, toHex, utf8 } from '../core/bytes';

const b58c = createBase58check(sha256);

export function tronAddressFromPrivateKey(priv: Uint8Array): string {
  const pub = secp256k1.getPublicKey(priv, false);
  const hash = keccak_256(pub.slice(1)).slice(12);
  return b58c.encode(concatBytes(new Uint8Array([0x41]), hash));
}

/** 21-byte address (0x41 + 20 bytes). Throws on bad checksum or prefix. */
export function decodeTronAddress(address: string): Uint8Array {
  const b = b58c.decode(address.trim());
  if (b.length !== 21 || b[0] !== 0x41) throw new Error('Not a Tron address');
  return b;
}

export function isTronAddress(address: string): boolean {
  try {
    decodeTronAddress(address);
    return true;
  } catch {
    return false;
  }
}

// ---------- minimal protobuf writer ----------
function varint(n: bigint): Uint8Array {
  if (n < 0n) throw new Error('negative varint');
  const out: number[] = [];
  do {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) b |= 0x80;
    out.push(b);
  } while (n > 0n);
  return Uint8Array.from(out);
}
const key = (field: number, wire: number) => varint(BigInt((field << 3) | wire));
const fVarint = (field: number, v: bigint) => concatBytes(key(field, 0), varint(v));
const fBytes = (field: number, b: Uint8Array) => concatBytes(key(field, 2), varint(BigInt(b.length)), b);

export interface TronRawTx {
  refBlockBytes: Uint8Array; // 2 bytes
  refBlockHash: Uint8Array; // 8 bytes
  expiration: bigint; // ms
  timestamp: bigint; // ms
  feeLimit?: bigint; // sun, TRC-20 only
  contract:
    | { kind: 'transfer'; owner: Uint8Array; to: Uint8Array; amount: bigint }
    | { kind: 'trigger'; owner: Uint8Array; contractAddress: Uint8Array; data: Uint8Array };
}

export function encodeRaw(tx: TronRawTx): Uint8Array {
  let typeId: number;
  let typeUrl: string;
  let value: Uint8Array;
  if (tx.contract.kind === 'transfer') {
    typeId = 1;
    typeUrl = 'type.googleapis.com/protocol.TransferContract';
    value = concatBytes(fBytes(1, tx.contract.owner), fBytes(2, tx.contract.to), fVarint(3, tx.contract.amount));
  } else {
    typeId = 31;
    typeUrl = 'type.googleapis.com/protocol.TriggerSmartContract';
    value = concatBytes(fBytes(1, tx.contract.owner), fBytes(2, tx.contract.contractAddress), fBytes(4, tx.contract.data));
  }
  const any = concatBytes(fBytes(1, utf8.encode(typeUrl)), fBytes(2, value));
  const contract = concatBytes(fVarint(1, BigInt(typeId)), fBytes(2, any));
  return concatBytes(
    fBytes(1, tx.refBlockBytes),
    fBytes(4, tx.refBlockHash),
    fVarint(8, tx.expiration),
    fBytes(11, contract),
    fVarint(14, tx.timestamp),
    ...(tx.feeLimit !== undefined ? [fVarint(18, tx.feeLimit)] : []),
  );
}

export function txIdOf(raw: Uint8Array): Uint8Array {
  return sha256(raw);
}

/** 65-byte signature r || s || v, v = 27 + recovery (TronWeb convention). */
export function signRaw(raw: Uint8Array, priv: Uint8Array): Uint8Array {
  const sig = secp256k1.Signature.fromBytes(
    secp256k1.sign(txIdOf(raw), priv, { prehash: false, format: 'recovered', lowS: true }),
    'recovered',
  );
  return concatBytes(sig.toBytes('compact'), new Uint8Array([27 + sig.recovery!]));
}

/** Full Transaction protobuf (raw_data + signature) for /wallet/broadcasthex. */
export function encodeSigned(raw: Uint8Array, signature: Uint8Array): string {
  return toHex(concatBytes(fBytes(1, raw), fBytes(2, signature)));
}

/** ABI data for transfer(address,uint256). */
export function trc20TransferData(to: Uint8Array, amount: bigint): Uint8Array {
  const out = new Uint8Array(4 + 32 + 32);
  out.set([0xa9, 0x05, 0x9c, 0xbb], 0);
  out.set(to.slice(1), 4 + 12); // drop 0x41 prefix, left-pad to 32 bytes
  let a = amount;
  for (let i = 67; i >= 36; i--) {
    out[i] = Number(a & 0xffn);
    a >>= 8n;
  }
  if (a !== 0n) throw new Error('Amount too large');
  return out;
}

/** Reads recipient and amount back out of a TRC-20 transfer call. */
export function readTrc20Transfer(data: Uint8Array): { to: Uint8Array; amount: bigint } {
  if (data.length !== 68 || toHex(data.slice(0, 4)) !== 'a9059cbb') throw new Error('Not a transfer call');
  const to = concatBytes(new Uint8Array([0x41]), data.slice(16, 36));
  let amount = 0n;
  for (let i = 36; i < 68; i++) amount = (amount << 8n) | BigInt(data[i]);
  return { to, amount };
}

export function encodeTronAddress(bytes21: Uint8Array): string {
  return b58c.encode(bytes21);
}
