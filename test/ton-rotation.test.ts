import { describe, expect, it } from 'vitest';
import { Address, Cell, beginCell, contractAddress, internal, loadMessage } from '@ton/core';
import { WalletContractV5R1 } from '@ton/ton';
import { keyPairFromSeed } from '@ton/crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { deriveEd25519 } from '../src/core/keys';
import { PATHS } from '../src/core/networks';
import { mnemonicToSeed } from '../src/core/keys';
import { getAdapter } from '../src/chains';
import { buildExternalBoc, pickGramSource, pickJettonSource, tonAddressFromPublicKey, tonKeyPath, tonSigningKey, tonWallet } from '../src/chains/ton';
import { TEST_MNEMONIC } from './fixtures';
import { deriveAllAddresses, MAX_TON_LEGACY, tonLegacyKey } from '../src/core/wallet';

const seed = mnemonicToSeed(TEST_MNEMONIC);
const w5 = getAdapter('ton', 'mainnet', 'w5');
const v4 = getAdapter('ton', 'mainnet', 'v4');
const publicKey = (() => {
  const priv = deriveEd25519(seed, PATHS.ton);
  return ed25519.getPublicKey(priv);
})();
/** Public key of TON account i, worked out straight from the SLIP-10 path, not through the adapter. */
const pubAt = (i: number) => ed25519.getPublicKey(deriveEd25519(seed, `m/44'/607'/${i}'`));

/**
 * The wallet id (a 32-bit number packed into the wallet data) for a subwallet, worked out by hand:
 * context = marker(1) | workchain(8) | version(8) | subwallet(15), then XORed with the network id.
 */
function walletIdByHand(subwallet: number, networkGlobalId = -239): number {
  const ctx = beginCell()
    .storeUint(1, 1) // client context marker
    .storeInt(0, 8) // workchain
    .storeUint(0, 8) // wallet version v5r1
    .storeUint(subwallet, 15)
    .endCell()
    .beginParse()
    .loadInt(32);
  return (ctx ^ networkGlobalId) >>> 0;
}

/**
 * Builds the wallet v5 address by hand from the contract data layout, so this test does not trust the
 * same code path as the app: data = isSigAuthAllowed(1) | seqno(32) | walletId(32) | pubkey(256) | plugins(1).
 */
function addressByHand(pub: Uint8Array, subwallet: number, networkGlobalId = -239): Address {
  const data = beginCell()
    .storeUint(1, 1) // signature auth allowed
    .storeUint(0, 32) // seqno
    .storeUint(walletIdByHand(subwallet, networkGlobalId), 32)
    .storeBuffer(Buffer.from(pub), 32)
    .storeBit(0) // empty plugins dict
    .endCell();
  const code = WalletContractV5R1.create({ publicKey: Buffer.from(pub) }).init.code;
  return contractAddress(0, { code, data });
}

describe('TON address rotation (wallet v5: each address is its own account key)', () => {
  // What v0.7.0/v0.7.1 handed out: subwallet numbers of account 0 (one key, many addresses).
  const OLD_SUBWALLET: Record<number, string> = {
    1: 'UQAQ2EVNuLMgIXci0FFXeNkHYVZbbNXIj-s-1cHMO5dbF-rX',
    2: 'UQC2TXgelUPKGXCjy7xbBxT6xVQPmvYZtwDmrC_33Ri7Q2Nh',
    3: 'UQAh-3p2BENxHTw_-wkCWbaAGJf-XnML-QblemrP2Uop4-Rt',
  };

  it('derives the address the wallet contract itself would use for account i', () => {
    for (const i of [0, 1, 2, 3, 7, 9999]) {
      expect(w5.deriveAddress(seed, i)).toBe(addressByHand(pubAt(i), 0).toString({ bounceable: false, urlSafe: true }));
    }
  });

  it('matches the address @ton/ton builds from that account public key', () => {
    for (const i of [0, 1, 4]) {
      const lib = WalletContractV5R1.create({ publicKey: Buffer.from(pubAt(i)) });
      expect(w5.deriveAddress(seed, i)).toBe(lib.address.toString({ bounceable: false, urlSafe: true }));
    }
  });

  it('gives every receive address its own public key, so nothing on-chain ties them together', () => {
    const keys = [0, 1, 2, 3, 7].map((i) => Buffer.from(pubAt(i)).toString('hex'));
    expect(new Set(keys).size).toBe(5);
    expect(Buffer.from(pubAt(1)).toString('hex')).not.toBe(Buffer.from(publicKey).toString('hex'));
    for (const i of [1, 2, 3]) {
      // index 1..3 are no longer the old shared-key subwallet addresses
      expect(w5.deriveAddress(seed, i)).not.toBe(OLD_SUBWALLET[i]);
      expect(w5.deriveAddress(seed, i)).not.toBe(w5.deriveAddress(seed, 0));
    }
  });

  it('keeps index 0 and the v4 address exactly as before', () => {
    // Pinned so an accidental change to the derivation shows up here.
    expect(w5.deriveAddress(seed, 0)).toBe('UQBHyu-oZVDHRYQ1-rKlGqpHy5yAqanPBirEQNMNOmfHLtaT');
    expect(v4.deriveAddress(seed)).toBe('UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY');
    expect(tonKeyPath(0)).toBe(PATHS.ton);
  });

  it('gives every address a different one, and testnet addresses are separate', () => {
    const mainnet = [0, 1, 2, 3].map((i) => w5.deriveAddress(seed, i));
    expect(new Set(mainnet).size).toBe(4);
    expect(getAdapter('ton', 'testnet', 'w5').deriveAddress(seed, 1)).not.toBe(mainnet[1]);
  });

  it('derives a whole batch the same as one by one', () => {
    expect(w5.deriveAddresses!(seed, [3, 4, 5])).toEqual([3, 4, 5].map((i) => w5.deriveAddress(seed, i)));
  });

  it('still knows the old subwallet addresses, so payments made to them stay spendable', () => {
    expect(w5.deriveLegacyAddresses!(seed, [1, 2, 3])).toEqual([OLD_SUBWALLET[1], OLD_SUBWALLET[2], OLD_SUBWALLET[3]]);
    expect(v4.deriveLegacyAddresses!(seed, [1])).toEqual([]);
  });

  it('refuses account numbers out of range, bad subwallets, and rotation on v4', () => {
    expect(() => w5.deriveAddress(seed, 65536)).toThrow(/account/);
    expect(() => w5.deriveAddress(seed, -1)).toThrow(/account/);
    expect(() => w5.deriveAddress(seed, 1.5)).toThrow(/account/);
    expect(() => v4.deriveAddress(seed, 1)).toThrow(/single address/);
    expect(() => w5.deriveLegacyAddresses!(seed, [32768])).toThrow(/subwallet/);
  });

  it('signs from a rotated address with that account own key, at subwallet 0', () => {
    const k = tonSigningKey({ index: 3, address: w5.deriveAddress(seed, 3) });
    expect(k).toEqual({ keyIndex: 3, subwallet: 0 });
    const secretKey = keyPairFromSeed(Buffer.from(deriveEd25519(seed, tonKeyPath(k.keyIndex)))).secretKey;
    const wallet = tonWallet(pubAt(3), 'w5', 'mainnet', k.subwallet);
    expect(wallet.address.toString({ bounceable: false, urlSafe: true })).toBe(w5.deriveAddress(seed, 3));
    const to = Address.parse('UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY');
    const boc = buildExternalBoc(wallet, secretKey, 5, true, internal({ to, value: 1_000_000n, bounce: false }));
    const msg = loadMessage(Cell.fromBoc(boc)[0].beginParse());
    // The external message must be addressed to account 3, not to index 0.
    expect((msg.info as any).dest.toString({ bounceable: false, urlSafe: true })).toBe(w5.deriveAddress(seed, 3));

    // v5r1 packs the signature at the tail: [auth(32) | walletId(32) | validUntil(32) | seqno(32) | actions(2)] + sig(512)
    const sl = msg.body.beginParse();
    const signingBits = sl.loadBits(msg.body.bits.length - 512);
    const signature = sl.loadBuffer(64);
    const signing = beginCell().storeBits(signingBits).storeRef(msg.body.refs[0]).endCell();
    // Signed by account 3's key - and account 0's key did not sign it.
    expect(ed25519.verify(signature, signing.hash(), pubAt(3))).toBe(true);
    expect(ed25519.verify(signature, signing.hash(), publicKey)).toBe(false);
    const head = beginCell().storeBits(signingBits.substring(0, 64)).endCell().beginParse();
    head.loadUint(32); // auth type (external, signed)
    expect(head.loadUint(32)).toBe(walletIdByHand(0)); // plain subwallet 0 of its own key
  });

  it('signs an old subwallet address with the account 0 key and that subwallet number', () => {
    const k = tonSigningKey({ index: 2, address: '', keyIndex: 0, subwallet: 2, label: 'old address #2' });
    expect(k).toEqual({ keyIndex: 0, subwallet: 2 });
    const wallet = tonWallet(publicKey, 'w5', 'mainnet', k.subwallet);
    expect(wallet.address.toString({ bounceable: false, urlSafe: true })).toBe(OLD_SUBWALLET[2]);
  });
});

describe('TON: which address pays when the money is spread out', () => {
  const src = (index: number, bal: bigint) => ({ src: { index, address: `addr${index}` }, bal });
  const RESERVE = 15_000_000n;

  it('uses the first address that covers amount + fee', () => {
    const held = [src(0, 10_000_000n), src(1, 500_000_000n), src(2, 900_000_000n)];
    expect(pickGramSource(held, 400_000_000n, false, RESERVE).src.index).toBe(1);
  });

  it('falls back to the biggest address so the error can name it', () => {
    const held = [src(0, 1_000_000n), src(1, 60_000_000n)];
    expect(pickGramSource(held, 500_000_000n, false, RESERVE).src.index).toBe(1);
  });

  it('send-all takes the biggest balance, not the sum', () => {
    const held = [src(0, 10_000_000n), src(1, 70_000_000n), src(2, 20_000_000n)];
    expect(pickGramSource(held, 0n, true, RESERVE).bal).toBe(70_000_000n);
  });

  it('picks the jetton wallet that holds the tokens', () => {
    const held = [src(0, 0n), src(1, 5_000_000n), src(2, 900_000n)];
    expect(pickJettonSource(held, 1_000_000n, false)?.src.index).toBe(1);
    expect(pickJettonSource(held, 6_000_000n, false)).toBeUndefined();
    expect(pickJettonSource(held, 1n, true)?.src.index).toBe(1);
    expect(pickJettonSource([], 1n, false)).toBeUndefined();
  });
});

describe('TON rotated addresses stay well formed', () => {
  it('shows them plain (non-bounceable, url-safe) on mainnet', () => {
    const a = tonAddressFromPublicKey(pubAt(2), 'w5', 'mainnet', 0);
    expect(a).toBe(w5.deriveAddress(seed, 2));
    const parsed = Address.parseFriendly(a);
    expect(parsed.isBounceable).toBe(false);
    expect(parsed.isTestOnly).toBe(false);
  });
});

describe('old TON addresses in the address book', () => {
  it('has none when prefs say none were handed out', () => {
    const book = deriveAllAddresses(seed);
    expect(Object.keys(book).filter((k) => k.includes(':ton:legacy:'))).toEqual([]);
  });

  it('adds the old subwallet addresses under their own keys, mainnet only', () => {
    const book = deriveAllAddresses(seed, {}, 2);
    expect(book[tonLegacyKey('mainnet', 1)]).toBe('UQAQ2EVNuLMgIXci0FFXeNkHYVZbbNXIj-s-1cHMO5dbF-rX');
    expect(book[tonLegacyKey('mainnet', 2)]).toBe('UQC2TXgelUPKGXCjy7xbBxT6xVQPmvYZtwDmrC_33Ri7Q2Nh');
    expect(book[tonLegacyKey('mainnet', 3)]).toBeUndefined();
    expect(book[tonLegacyKey('testnet', 1)]).toBeUndefined();
    // They never collide with the current receive addresses.
    expect(Object.values(book).filter((a) => a === 'UQAQ2EVNuLMgIXci0FFXeNkHYVZbbNXIj-s-1cHMO5dbF-rX')).toHaveLength(1);
  });

  it('caps the count, so a tampered prefs file cannot flood TON with requests', () => {
    const book = deriveAllAddresses(seed, {}, 500);
    expect(Object.keys(book).filter((k) => k.includes(':ton:legacy:'))).toHaveLength(MAX_TON_LEGACY);
  });
});
