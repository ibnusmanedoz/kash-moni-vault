import { describe, expect, it } from 'vitest';
import { Address, Cell, beginCell, contractAddress, internal, loadMessage } from '@ton/core';
import { loadWalletIdV5R1 } from '@ton/ton/dist/wallets/v5r1/WalletV5R1WalletId';
import { WalletContractV5R1 } from '@ton/ton';
import { keyPairFromSeed } from '@ton/crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { deriveEd25519 } from '../src/core/keys';
import { PATHS } from '../src/core/networks';
import { mnemonicToSeed } from '../src/core/keys';
import { getAdapter } from '../src/chains';
import { buildExternalBoc, pickGramSource, pickJettonSource, tonAddressFromPublicKey, tonWallet } from '../src/chains/ton';
import { TEST_MNEMONIC } from './fixtures';
import { addressKey, bookIsCurrent, deriveAllAddresses } from '../src/core/wallet';

const seed = mnemonicToSeed(TEST_MNEMONIC);
const w5 = getAdapter('ton', 'mainnet', 'w5');
const v4 = getAdapter('ton', 'mainnet', 'v4');
const publicKey = (() => {
  const priv = deriveEd25519(seed, PATHS.ton);
  return ed25519.getPublicKey(priv);
})();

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

describe('TON address rotation (wallet v5 subwallet numbers)', () => {
  it('derives the subwallet address the wallet contract itself would use', () => {
    for (const i of [0, 1, 2, 3, 7, 9999]) {
      expect(w5.deriveAddress(seed, i)).toBe(addressByHand(publicKey, i).toString({ bounceable: false, urlSafe: true }));
    }
  });

  it('matches the address @ton/ton builds for the same subwallet number', () => {
    for (const i of [0, 1, 4]) {
      const lib = WalletContractV5R1.create({
        publicKey: Buffer.from(publicKey),
        walletId: { networkGlobalId: -239, context: { walletVersion: 'v5r1', workchain: 0, subwalletNumber: i } },
      });
      expect(w5.deriveAddress(seed, i)).toBe(lib.address.toString({ bounceable: false, urlSafe: true }));
    }
  });

  it('keeps index 0 and the v4 address exactly as before', () => {
    // Pinned so an accidental change to the derivation shows up here.
    expect(w5.deriveAddress(seed, 0)).toBe('UQBHyu-oZVDHRYQ1-rKlGqpHy5yAqanPBirEQNMNOmfHLtaT');
    expect(w5.deriveAddress(seed, 1)).toBe('UQAQ2EVNuLMgIXci0FFXeNkHYVZbbNXIj-s-1cHMO5dbF-rX');
    expect(w5.deriveAddress(seed, 2)).toBe('UQC2TXgelUPKGXCjy7xbBxT6xVQPmvYZtwDmrC_33Ri7Q2Nh');
    expect(w5.deriveAddress(seed, 3)).toBe('UQAh-3p2BENxHTw_-wkCWbaAGJf-XnML-QblemrP2Uop4-Rt');
    expect(v4.deriveAddress(seed)).toBe('UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY');
  });

  it('gives every address a different one, and testnet addresses are separate', () => {
    const mainnet = [0, 1, 2, 3].map((i) => w5.deriveAddress(seed, i));
    expect(new Set(mainnet).size).toBe(4);
    expect(getAdapter('ton', 'testnet', 'w5').deriveAddress(seed, 1)).not.toBe(mainnet[1]);
  });

  it('derives a whole batch the same as one by one', () => {
    expect(w5.deriveAddresses!(seed, [3, 4, 5])).toEqual([3, 4, 5].map((i) => w5.deriveAddress(seed, i)));
  });

  it('refuses subwallet numbers the wallet id cannot hold, and refuses rotation on v4', () => {
    expect(() => w5.deriveAddress(seed, 32768)).toThrow(/subwallet/);
    expect(() => w5.deriveAddress(seed, -1)).toThrow(/subwallet/);
    expect(() => w5.deriveAddress(seed, 1.5)).toThrow(/subwallet/);
    expect(() => v4.deriveAddress(seed, 1)).toThrow(/single address/);
  });

  it('signs a transfer from the rotated address, with the wallet id of that subwallet', () => {
    const secretKey = keyPairFromSeed(Buffer.from(deriveEd25519(seed, PATHS.ton))).secretKey;
    const wallet = tonWallet(publicKey, 'w5', 'mainnet', 3);
    const to = Address.parse('UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY');
    const boc = buildExternalBoc(wallet, secretKey, 5, true, internal({ to, value: 1_000_000n, bounce: false }));
    const msg = loadMessage(Cell.fromBoc(boc)[0].beginParse());
    // The external message must be addressed to the rotated address, not to subwallet 0.
    expect((msg.info as any).dest.toString({ bounceable: false, urlSafe: true })).toBe(w5.deriveAddress(seed, 3));

    // v5r1 packs the signature at the tail: [auth(32) | walletId(32) | validUntil(32) | seqno(32) | actions(2)] + sig(512)
    const s = msg.body.beginParse();
    const signingBits = s.loadBits(msg.body.bits.length - 512);
    const signature = s.loadBuffer(64);
    const signing = beginCell().storeBits(signingBits).storeRef(msg.body.refs[0]).endCell();
    // The wallet signs the hash of that cell; verify it with the account's public key.
    expect(ed25519.verify(signature, signing.hash(), publicKey)).toBe(true);
    const head = beginCell().storeBits(signingBits.substring(0, 64)).endCell().beginParse();
    head.loadUint(32); // auth type (external, signed)
    const signedWalletId = head.loadUint(32);
    expect(signedWalletId).toBe(walletIdByHand(3));
    expect(signedWalletId).not.toBe(walletIdByHand(0)); // so it cannot be mistaken for subwallet 0
    expect(loadWalletIdV5R1(BigInt(signedWalletId), -239).context).toEqual({ walletVersion: 'v5r1', workchain: 0, subwalletNumber: 3 });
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
    const a = tonAddressFromPublicKey(publicKey, 'w5', 'mainnet', 2);
    expect(a).toBe(w5.deriveAddress(seed, 2));
    const parsed = Address.parseFriendly(a);
    expect(parsed.isBounceable).toBe(false);
    expect(parsed.isTestOnly).toBe(false);
  });
});

describe('stale unlocked sessions are rejected', () => {
  // v0.6.0 and older stored the TON W5 address under `mainnet:ton:w5` (no subwallet number).
  const fresh = deriveAllAddresses(seed);
  it('accepts a book this version derived', () => {
    expect(bookIsCurrent(fresh)).toBe(true);
  });

  it('rejects a book from before W5 rotation, so the vault asks for the password again', () => {
    const old: Record<string, string> = {};
    for (const [k, v] of Object.entries(fresh)) if (!k.includes(':ton:w5:')) old[k] = v;
    old['mainnet:ton:w5'] = fresh[addressKey('mainnet', 'ton', 'w5', 0)];
    old['testnet:ton:w5'] = fresh[addressKey('testnet', 'ton', 'w5', 0)];
    expect(bookIsCurrent(old)).toBe(false);
  });

  it('rejects a book missing any chain, a network or the TON v4 address', () => {
    const noTon = { ...fresh };
    for (const k of Object.keys(noTon)) if (k.includes(':ton:')) delete noTon[k];
    expect(bookIsCurrent(noTon)).toBe(false);

    const noTestnet = { ...fresh };
    for (const k of Object.keys(noTestnet)) if (k.startsWith('testnet:')) delete noTestnet[k];
    expect(bookIsCurrent(noTestnet)).toBe(false);

    const noV4 = { ...fresh };
    delete noV4[addressKey('mainnet', 'ton', 'v4')];
    expect(bookIsCurrent(noV4)).toBe(false);
  });
});
