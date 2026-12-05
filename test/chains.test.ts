import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as btc from '@scure/btc-signer';
import { secp256k1, schnorr } from '@noble/curves/secp256k1.js';
import { Address } from '@ton/ton';
import { parseTransaction, recoverTransactionAddress, type TransactionSerializable } from 'viem';
import { deriveSecp256k1, mnemonicToSeed } from '../src/core/keys';
import { fromHex, toHex } from '../src/core/bytes';
import { allHosts, coinsFor, EVM_CHAINS, PATHS, USDT } from '../src/core/networks';
import { deriveAllAddresses, addressKey } from '../src/core/wallet';
import { getAdapter } from '../src/chains';
import { describeEvmTx, signEvmTx } from '../src/chains/evm';
import { btcNetwork, DASH_MAINNET, describeUtxoTx, utxoAdapter } from '../src/chains/utxo';
import { jettonTransferBody, readJettonTransferBody, tonAddressFromPublicKey } from '../src/chains/ton';
import { addressFromPrivateKey, payToAddressScript, sigHash, signTxWith, type KaspaTx } from '../src/chains/kaspaCore';
import type { Coin } from '../src/core/types';
import { REF, TEST_MNEMONIC } from './fixtures';

const seed = mnemonicToSeed(TEST_MNEMONIC);
const A = (c: Parameters<typeof getAdapter>[0], mode: 'mainnet' | 'testnet' = 'mainnet') => getAdapter(c, mode, 'w5');

describe('addresses from the test phrase (cross-checked with independent implementations)', () => {
  it('BTC index 0 = BIP-84 spec example, index 1 = bip_utils', () => {
    expect(A('btc').deriveAddress(seed)).toBe(REF.btc);
    expect(A('btc').deriveAddress(seed, 1)).toBe(REF.btc1);
    expect(A('btc').deriveAddresses!(seed, [0, 1])).toEqual([REF.btc, REF.btc1]);
  });
  it('BTC testnet', () => {
    expect(A('btc', 'testnet').deriveAddress(seed)).toBe(REF.btcTestnet);
  });
  it('one 0x address on all four EVM chains', () => {
    for (const c of EVM_CHAINS) expect(A(c).deriveAddress(seed)).toBe(REF.evm);
  });
  it('Dash mainnet indexes 0 and 1, and testnet', () => {
    expect(A('dash').deriveAddress(seed)).toBe(REF.dash0);
    expect(A('dash').deriveAddresses!(seed, [0, 1])).toEqual([REF.dash0, REF.dash1]);
    expect(A('dash', 'testnet').deriveAddress(seed)).toBe(REF.dashTestnet0);
  });
  it('Tron', () => {
    expect(A('tron').deriveAddress(seed)).toBe(REF.tron);
  });
  it('Kaspa indexes 0 and 1 (OKX reference)', () => {
    expect(A('kaspa').deriveAddress(seed)).toBe(REF.kaspa);
    expect(A('kaspa').deriveAddresses!(seed, [0, 1])).toEqual([REF.kaspa, REF.kaspa1]);
    expect(A('kaspa', 'testnet').deriveAddress(seed).startsWith('kaspatest:')).toBe(true);
  });
  it('TON W5 and v4 differ, both valid, testnet flagged', () => {
    const pub = fromHex(REF.tonPub);
    const w5 = tonAddressFromPublicKey(pub, 'w5', 'mainnet');
    const v4 = tonAddressFromPublicKey(pub, 'v4', 'mainnet');
    expect(w5).not.toBe(v4);
    expect(w5.startsWith('UQ')).toBe(true);
    expect(A('ton').deriveAddress(seed)).toBe(w5);
    expect(A('ton').validateAddress(v4)).toBe(true);
    expect(tonAddressFromPublicKey(pub, 'w5', 'testnet').startsWith('0Q')).toBe(true);
  });
  it('deriveAllAddresses covers lookahead and honours receive index', () => {
    const book = deriveAllAddresses(seed, { 'mainnet:btc': 5 });
    expect(book[addressKey('mainnet', 'btc', 'w5', 0)]).toBe(REF.btc);
    expect(book[addressKey('mainnet', 'btc', 'w5', 1)]).toBe(REF.btc1);
    expect(book[addressKey('mainnet', 'btc', 'w5', 15)]).toBeDefined();
    expect(book[addressKey('mainnet', 'btc', 'w5', 16)]).toBeUndefined();
    expect(book[addressKey('mainnet', 'dash', 'w5', 10)]).toBeDefined();
    expect(book[addressKey('mainnet', 'tron', 'w5')]).toBe(REF.tron);
    expect(book[addressKey('mainnet', 'polygon', 'w5')]).toBe(REF.evm);
  });
});

describe('address validation rejects other chains', () => {
  const cases: [Parameters<typeof getAdapter>[0], string][] = [
    ['btc', REF.evm],
    ['btc', REF.dash0],
    ['eth', REF.btc],
    ['polygon', REF.tron],
    ['kaspa', REF.btc],
    ['ton', REF.kaspa],
    ['tron', REF.evm],
    ['dash', REF.btc],
    ['dash', REF.tron],
  ];
  it.each(cases)('%s rejects %s', (chain, addr) => {
    expect(A(chain).validateAddress(addr)).toBe(false);
  });
  it('EVM rejects a bad checksum', () => {
    expect(A('eth').validateAddress(REF.evm.replace('Ef', 'eF'))).toBe(false);
    expect(A('arbitrum').validateAddress(REF.evm.toLowerCase())).toBe(true);
  });
  it('BTC rejects a changed character and testnet addresses', () => {
    expect(A('btc').validateAddress(REF.btc.slice(0, -1) + 'v')).toBe(false);
    expect(A('btc').validateAddress(REF.btcTestnet)).toBe(false);
  });
  it('Dash rejects a changed character and testnet addresses', () => {
    expect(A('dash').validateAddress(REF.dash0.slice(0, -1) + 'z')).toBe(false);
    expect(A('dash').validateAddress(REF.dashTestnet0)).toBe(false);
    expect(A('dash', 'testnet').validateAddress(REF.dashTestnet0)).toBe(true);
  });
});

describe('coin list', () => {
  it('has USDT on six networks with the published contracts', () => {
    const usdt = coinsFor('mainnet').filter((c) => c.symbol === 'USDT');
    expect(usdt.map((c) => c.chain).sort()).toEqual(['arbitrum', 'bsc', 'eth', 'polygon', 'ton', 'tron']);
    expect(usdt.find((c) => c.chain === 'polygon')!.contract).toBe(USDT.polygon);
    expect(new Set(coinsFor('mainnet').map((c) => c.id)).size).toBe(coinsFor('mainnet').length);
  });
  it('testnet has natives only', () => {
    expect(coinsFor('testnet').every((c) => !c.contract)).toBe(true);
  });
});

describe('every API host is allowed by both CSPs and the manifest', () => {
  const html = readFileSync('index.html', 'utf8');
  const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
  it.each(allHosts())('%s', (host) => {
    expect(html).toContain(`https://${host}`);
    expect(manifest.content_security_policy.extension_pages).toContain(`https://${host}`);
    expect(manifest.host_permissions).toContain(`https://${host}/*`);
  });
});

describe('EVM signing', () => {
  const priv = deriveSecp256k1(seed, PATHS.evm);
  const to = '0x000000000000000000000000000000000000dEaD';
  const tx: TransactionSerializable = {
    type: 'eip1559',
    chainId: 137,
    nonce: 7,
    to,
    value: 12345n,
    gas: 21000n,
    maxFeePerGas: 3_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  };
  it('signature recovers to our address and fields are preserved', async () => {
    const raw = signEvmTx(tx, priv);
    expect(await recoverTransactionAddress({ serializedTransaction: raw as any })).toBe(REF.evm);
    const p = parseTransaction(raw);
    expect(p.to?.toLowerCase()).toBe(to.toLowerCase());
    expect(p.value).toBe(12345n);
    expect(p.chainId).toBe(137);
  });
  it('legacy transactions sign too', async () => {
    const raw = signEvmTx({ type: 'legacy', chainId: 56, nonce: 0, to, value: 1n, gas: 21000n, gasPrice: 1_000_000_000n }, priv);
    expect(await recoverTransactionAddress({ serializedTransaction: raw as any })).toBe(REF.evm);
  });
  it('describe reads token recipient and amount from calldata', () => {
    const data =
      '0xa9059cbb000000000000000000000000000000000000000000000000000000000000dead00000000000000000000000000000000000000000000000000000000000003e8';
    const d = describeEvmTx({ ...tx, to: USDT.arbitrum, value: 0n, data }, USDT.arbitrum);
    expect(d.to).toBe(to);
    expect(d.amount).toBe(1000n);
    expect(() => describeEvmTx({ ...tx, to: USDT.arbitrum, value: 5n, data }, USDT.arbitrum)).toThrow();
    expect(() => describeEvmTx({ ...tx, to: USDT.polygon, value: 0n, data }, USDT.arbitrum)).toThrow();
    expect(() => describeEvmTx({ ...tx, data }, undefined)).toThrow();
  });
});

// ---------- UTXO multi-address send, fully offline with a mocked API ----------
type U = { txid: string; vout: number; value: bigint; confirmed: boolean };

function fakePrevTx(script: Uint8Array, amount: bigint, salt: number) {
  const prev = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  prev.addOutput({ script, amount });
  prev.addInput({ txid: new Uint8Array(32).fill(salt), index: 0, finalScriptSig: new Uint8Array([0]) });
  return { id: prev.id, raw: toHex(prev.toBytes(true, false)) };
}

function mockUtxo(chain: 'btc' | 'dash', legacy: boolean) {
  const network = chain === 'btc' ? btcNetwork('mainnet') : DASH_MAINNET;
  const addressOf = (pub: Uint8Array) => (legacy ? btc.p2pkh(pub, network).address! : btc.p2wpkh(pub, network).address!);
  const parentPath = chain === 'btc' ? "m/84'/0'/0'/0" : "m/44'/5'/0'/0";
  const utxos: Record<string, U[]> = {};
  const raws: Record<string, string> = {};
  let broadcast = '';
  const adapter = utxoAdapter({
    chain,
    network,
    label: chain,
    symbol: chain.toUpperCase(),
    path: (i) => `${parentPath}/${i}`,
    parentPath,
    addressOf,
    legacy,
    api: {
      balance: async () => 0n,
      hasHistory: async () => false,
      utxos: async (a) => utxos[a] ?? [],
      rawTx: async (id) => raws[id],
      feeRate: async () => 2,
      broadcast: async (hex) => ((broadcast = hex), 'txid'),
      history: async () => [],
    },
    explorerTx: (h) => h,
    explorerAddress: (a) => a,
  });
  const fund = (address: string, amount: bigint, salt: number) => {
    const script = btc.OutScript.encode(btc.Address(network).decode(address));
    const p = fakePrevTx(script, amount, salt);
    raws[p.id] = p.raw;
    (utxos[address] ??= []).push({ txid: p.id, vout: 0, value: amount, confirmed: true });
  };
  return { adapter, network, fund, getBroadcast: () => broadcast };
}

const coin = (chain: 'btc' | 'dash'): Coin => ({ id: chain, chain, symbol: chain.toUpperCase(), name: chain, decimals: 8, visibleByDefault: true });

describe.each([
  ['btc', false, REF.btc, REF.btc1, 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'],
  ['dash', true, REF.dash0, REF.dash1, 'XbctnEsgWTn5j1co3emZynemxSFPqkLRKZ'],
] as const)('%s: spend coins from receive addresses #0 and #1', (chain, legacy, a0, a1, dest0) => {
  it('builds, signs each input with its own key, and broadcasts', async () => {
    const m = mockUtxo(chain, legacy);
    const dest = chain === 'dash' ? btc.p2pkh(secp256k1.getPublicKey(new Uint8Array(32).fill(9), true), DASH_MAINNET).address! : dest0;
    if (chain === 'dash') expect(m.adapter.validateAddress(dest)).toBe(true);
    m.fund(a0, 60_000n, 1);
    m.fund(a1, 70_000n, 2);
    const p = await m.adapter.prepare({
      coin: coin(chain),
      from: a0,
      sources: [
        { index: 0, address: a0 },
        { index: 1, address: a1 },
      ],
      to: dest,
      amount: 100_000n,
      feeLevel: 'normal',
    });
    expect(p.preview.to).toBe(dest);
    expect(p.preview.amount).toBe(100_000n);
    expect(p.preview.fee).toBeGreaterThan(0n);
    expect(p.preview.fee).toBeLessThan(3_000n);
    await m.adapter.signAndBroadcast(p, seed);
    const tx = btc.Transaction.fromRaw(fromHex(m.getBroadcast()), { allowUnknownOutputs: true });
    expect(tx.inputsLength).toBe(2);
    const d = describeUtxoTx(
      (() => {
        // re-attach amounts so fee can be computed: use the prepared PSBT
        return btc.Transaction.fromPSBT((p.unsigned as any).psbt);
      })(),
      m.network,
      [a0, a1],
    );
    expect(d.to).toBe(dest);
    // Each input carries the public key of the address that owns it.
    const pubs = new Set<string>();
    for (let i = 0; i < tx.inputsLength; i++) {
      const inp = tx.getInput(i);
      const pub = legacy ? inp.finalScriptSig!.slice(-33) : inp.finalScriptWitness![1];
      pubs.add(toHex(pub));
    }
    expect(pubs.size).toBe(2);
    // change goes back to #0
    const outs = Array.from({ length: tx.outputsLength }, (_, i) => btc.Address(m.network).encode(btc.OutScript.decode(tx.getOutput(i).script!)));
    expect(outs).toContain(dest);
    expect(outs).toContain(a0);
  });
});

describe('Kaspa: inputs from two addresses are signed with their own keys', () => {
  it('signatures verify per input', () => {
    const k0 = fromHex(REF.kaspaPriv);
    const k1 = fromHex(REF.kaspaPriv1);
    expect(addressFromPrivateKey(k1, 'kaspa')).toBe(REF.kaspa1);
    const s0 = toHex(payToAddressScript(REF.kaspa, 'kaspa'));
    const s1 = toHex(payToAddressScript(REF.kaspa1, 'kaspa'));
    const tx: KaspaTx = {
      inputs: [
        { txId: '11'.repeat(32), index: 0, amount: 100_000_000n, scriptPublicKey: s0 },
        { txId: '22'.repeat(32), index: 0, amount: 200_000_000n, scriptPublicKey: s1 },
      ],
      outputs: [{ amount: 250_000_000n, scriptPublicKey: s0 }],
    };
    const sigs = signTxWith(tx, (i) => (i === 0 ? k0 : k1));
    expect(schnorr.verify(fromHex(sigs[0]).slice(1, 65), sigHash(tx, 0), schnorr.getPublicKey(k0))).toBe(true);
    expect(schnorr.verify(fromHex(sigs[1]).slice(1, 65), sigHash(tx, 1), schnorr.getPublicKey(k1))).toBe(true);
    expect(schnorr.verify(fromHex(sigs[1]).slice(1, 65), sigHash(tx, 1), schnorr.getPublicKey(k0))).toBe(false);
  });
});

describe('TON USDT (jetton) transfer body', () => {
  it('round-trips amount, destination, response address and memo', () => {
    const me = Address.parse(tonAddressFromPublicKey(fromHex(REF.tonPub), 'w5', 'mainnet'));
    const to = Address.parse(tonAddressFromPublicKey(fromHex(REF.tonPub), 'v4', 'mainnet'));
    const body = jettonTransferBody({ amount: 12_500_000n, to, responseTo: me, memo: 'deposit 4471', queryId: 1n });
    const back = readJettonTransferBody(body);
    expect(back.amount).toBe(12_500_000n);
    expect(back.to.equals(to)).toBe(true);
    expect(back.responseTo.equals(me)).toBe(true);
    expect(back.memo).toBe('deposit 4471');
    const s = body.beginParse();
    expect(s.loadUint(32)).toBe(0x0f8a7ea5); // TEP-74 transfer op
  });
  it('works without a memo', () => {
    const me = Address.parse(tonAddressFromPublicKey(fromHex(REF.tonPub), 'w5', 'mainnet'));
    const back = readJettonTransferBody(jettonTransferBody({ amount: 1n, to: me, responseTo: me, queryId: 2n }));
    expect(back.memo).toBeUndefined();
  });
});

describe('secp256k1 sanity', () => {
  it('Tron and EVM share a curve but not an address format', () => {
    expect(REF.tron.startsWith('T')).toBe(true);
    expect(secp256k1.getPublicKey(fromHex(REF.tronPriv)).length).toBe(33);
  });
});
