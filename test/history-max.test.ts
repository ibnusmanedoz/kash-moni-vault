import { describe, expect, it } from 'vitest';
import * as btc from '@scure/btc-signer';
import { Address } from '@ton/ton';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { mnemonicToSeed } from '../src/core/keys';
import { fromHex, toHex } from '../src/core/bytes';
import { mergeHistory, utxoHistoryItem, decimalToUnits, base64ToHex } from '../src/chains/history';
import { parseEsploraTxs, parseInsightTxs, utxoAdapter, btcNetwork, DASH_MAINNET } from '../src/chains/utxo';
import { parseKaspaTxs } from '../src/chains/kaspa';
import { parseBlockscoutTokenTransfers, parseBlockscoutTxs } from '../src/chains/evm';
import { parseTrc20History, parseTrxHistory } from '../src/chains/tron';
import { parseJettonTransfers, tonAddressFromPublicKey } from '../src/chains/ton';
import { buildSweep, payToAddressScript } from '../src/chains/kaspaCore';
import { decodeTronAddress } from '../src/chains/tronCore';
import type { Coin } from '../src/core/types';
import { REF, TEST_MNEMONIC } from './fixtures';

const OTHER_BTC = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

describe('UTXO history (Bitcoin / Esplora)', () => {
  const own = new Set([REF.btc, REF.btc1]);
  const txs = parseEsploraTxs([
    {
      txid: 'aa',
      status: { confirmed: true, block_time: 1764835200 },
      vin: [{ prevout: { scriptpubkey_address: OTHER_BTC, value: 90000 } }],
      vout: [
        { scriptpubkey_address: REF.btc1, value: 50000 },
        { scriptpubkey_address: OTHER_BTC, value: 39000 },
      ],
      fee: 1000,
    },
    {
      txid: 'bb',
      status: { confirmed: false },
      vin: [
        { prevout: { scriptpubkey_address: REF.btc, value: 30000 } },
        { prevout: { scriptpubkey_address: REF.btc1, value: 50000 } },
      ],
      vout: [
        { scriptpubkey_address: OTHER_BTC, value: 60000 },
        { scriptpubkey_address: REF.btc, value: 19000 },
      ],
      fee: 1000,
    },
  ]);
  it('received: amount reaching our addresses, from the sender', () => {
    const h = utxoHistoryItem(txs[0], own);
    expect(h).toMatchObject({ direction: 'in', amount: 50000n, counterparty: OTHER_BTC, status: 'confirmed', time: 1764835200000 });
  });
  it('sent from two of our addresses: amount to others, change ignored, fee kept', () => {
    const h = utxoHistoryItem(txs[1], own);
    expect(h).toMatchObject({ direction: 'out', amount: 60000n, fee: 1000n, counterparty: OTHER_BTC, status: 'pending' });
  });
  it('merge removes duplicates and puts pending first', () => {
    const items = txs.map((t) => utxoHistoryItem(t, own));
    const merged = mergeHistory([items, [items[0]]]);
    expect(merged.map((m) => m.hash)).toEqual(['bb', 'aa']);
  });
});

describe('Dash (Insight) and Kaspa history', () => {
  it('Insight values in DASH decimals convert exactly', () => {
    expect(decimalToUnits('0.12345678', 8)).toBe(12345678n);
    const [t] = parseInsightTxs({
      txs: [{ txid: 'd1', time: 1700000000, confirmations: 3, vin: [{ addr: 'Xother', valueSat: 200000000 }], vout: [{ value: '1.50000000', scriptPubKey: { addresses: [REF.dash0] } }], fees: 0.0000226 }],
    });
    const h = utxoHistoryItem(t, new Set([REF.dash0]));
    expect(h).toMatchObject({ direction: 'in', amount: 150000000n, counterparty: 'Xother' });
  });
  it('Kaspa resolves sent amount from previous outpoints', () => {
    const [t] = parseKaspaTxs([
      {
        transaction_id: 'k1',
        block_time: 1764835200123,
        is_accepted: true,
        inputs: [{ previous_outpoint_address: REF.kaspa, previous_outpoint_amount: 500000000 }],
        outputs: [
          { amount: 200000000, script_public_key_address: REF.kaspa1 + 'x' },
          { amount: 299990000, script_public_key_address: REF.kaspa },
        ],
      },
    ]);
    const h = utxoHistoryItem(t, new Set([REF.kaspa]));
    expect(h).toMatchObject({ direction: 'out', amount: 200000000n, fee: 10000n, time: 1764835200123 });
  });
});

describe('EVM history (Blockscout)', () => {
  const me = REF.evm;
  it('native: in/out, skips zero-value contract calls, marks failures', () => {
    const items = parseBlockscoutTxs(
      {
        items: [
          { hash: '0x1', timestamp: '2026-12-01T10:00:00.000000Z', from: { hash: '0xAbC0000000000000000000000000000000000001' }, to: { hash: me.toLowerCase() }, value: '1000', fee: { value: '21' }, status: 'ok', block_number: 5 },
          { hash: '0x2', timestamp: '2026-12-02T10:00:00Z', from: { hash: me }, to: { hash: '0xdAC17F958D2ee523a2206206994597C13D831ec7' }, value: '0', status: 'ok', block_number: 6 },
          { hash: '0x3', timestamp: '2026-12-03T10:00:00Z', from: { hash: me }, to: { hash: '0x000000000000000000000000000000000000dEaD' }, value: '5', status: 'error', block_number: 7 },
        ],
      },
      me,
    );
    expect(items.map((i) => [i.hash, i.direction, i.amount, i.status])).toEqual([
      ['0x1', 'in', 1000n, 'confirmed'],
      ['0x3', 'out', 5n, 'failed'],
    ]);
  });
  it('token transfers', () => {
    const [t] = parseBlockscoutTokenTransfers(
      { items: [{ transaction_hash: '0xt', timestamp: '2026-12-01T00:00:00Z', from: { hash: me }, to: { hash: '0x000000000000000000000000000000000000dEaD' }, total: { value: '2500000', decimals: '6' } }] },
      me,
    );
    expect(t).toMatchObject({ hash: '0xt', direction: 'out', amount: 2500000n });
  });
});

describe('Tron history (TronGrid v1)', () => {
  const me = REF.tron;
  const meHex = toHex(decodeTronAddress(me));
  it('TRX transfers only, hex addresses converted', () => {
    const items = parseTrxHistory(
      {
        data: [
          { txID: 't1', block_timestamp: 1764835200000, ret: [{ contractRet: 'SUCCESS', fee: 0 }], raw_data: { contract: [{ type: 'TransferContract', parameter: { value: { owner_address: meHex, to_address: toHex(decodeTronAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')), amount: 1500000 } } }] } },
          { txID: 't2', block_timestamp: 1764835100000, ret: [{ contractRet: 'SUCCESS' }], raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: { value: {} } }] } },
        ],
      },
      me,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ direction: 'out', amount: 1500000n, counterparty: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' });
  });
  it('TRC-20 (USDT) transfers', () => {
    const [t] = parseTrc20History({ data: [{ transaction_id: 'u1', block_timestamp: 1, from: 'TXother', to: me, value: '25000000', type: 'Transfer' }] }, me);
    expect(t).toMatchObject({ direction: 'in', amount: 25000000n, counterparty: 'TXother' });
  });
});

describe('USDT on TON history (toncenter v3)', () => {
  const me = Address.parse(tonAddressFromPublicKey(fromHex(REF.tonPub), 'w5', 'mainnet'));
  const other = Address.parse(tonAddressFromPublicKey(fromHex(REF.tonPub), 'v4', 'mainnet'));
  it('matches raw-form addresses and converts the hash to hex', () => {
    const hashB64 = Buffer.from('11'.repeat(32), 'hex').toString('base64');
    const [t] = parseJettonTransfers(
      { jetton_transfers: [{ source: other.toRawString().toUpperCase(), destination: me.toRawString(), amount: '7000000', transaction_hash: hashB64, transaction_now: 1764835200, transaction_aborted: false }] },
      me,
    );
    expect(t).toMatchObject({ direction: 'in', amount: 7000000n, hash: '11'.repeat(32), time: 1764835200000 });
    expect(base64ToHex(hashB64)).toBe('11'.repeat(32));
  });
});

// ---------- Max ----------
const seed = mnemonicToSeed(TEST_MNEMONIC);

function sweepAdapter(chain: 'btc' | 'dash') {
  const legacy = chain === 'dash';
  const network = chain === 'btc' ? btcNetwork('mainnet') : DASH_MAINNET;
  const parentPath = chain === 'btc' ? "m/84'/0'/0'/0" : "m/44'/5'/0'/0";
  const addressOf = (pub: Uint8Array) => (legacy ? btc.p2pkh(pub, network).address! : btc.p2wpkh(pub, network).address!);
  const utxos: Record<string, any[]> = {};
  const raws: Record<string, string> = {};
  let sent = '';
  const fund = (address: string, amount: bigint, salt: number) => {
    const prev = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    prev.addOutput({ script: btc.OutScript.encode(btc.Address(network).decode(address)), amount });
    prev.addInput({ txid: new Uint8Array(32).fill(salt), index: 0, finalScriptSig: new Uint8Array([0]) });
    raws[prev.id] = toHex(prev.toBytes(true, false));
    (utxos[address] ??= []).push({ txid: prev.id, vout: 0, value: amount, confirmed: true });
  };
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
      feeRate: async () => 3,
      broadcast: async (hex) => ((sent = hex), 'txid'),
      history: async () => [],
    },
    explorerTx: (h) => h,
    explorerAddress: (a) => a,
  });
  return { adapter, network, fund, sent: () => sent };
}

describe.each([
  ['btc', REF.btc, REF.btc1, OTHER_BTC],
  ['dash', REF.dash0, REF.dash1, ''],
] as const)('Max on %s: every coin from every address, one output, fee deducted', (chain, a0, a1, dest0) => {
  it('sweeps', async () => {
    const m = sweepAdapter(chain);
    const dest = dest0 || btc.p2pkh(secp256k1.getPublicKey(new Uint8Array(32).fill(9), true), DASH_MAINNET).address!;
    m.fund(a0, 40_000n, 1);
    m.fund(a1, 60_000n, 2);
    const coin: Coin = { id: chain, chain, symbol: chain.toUpperCase(), name: chain, decimals: 8, visibleByDefault: true };
    const p = await m.adapter.prepare({
      coin,
      from: a0,
      sources: [
        { index: 0, address: a0 },
        { index: 1, address: a1 },
      ],
      to: dest,
      amount: 100_000n,
      feeLevel: 'normal',
      max: true,
    });
    expect(p.preview.to).toBe(dest);
    expect(p.preview.amount + p.preview.fee).toBe(100_000n); // everything, minus exactly the fee
    expect(p.preview.fee).toBeGreaterThan(0n);
    await m.adapter.signAndBroadcast(p, seed);
    const tx = btc.Transaction.fromRaw(fromHex(m.sent()), { allowUnknownOutputs: true });
    expect(tx.inputsLength).toBe(2);
    expect(tx.outputsLength).toBe(1);
    expect(btc.Address(m.network).encode(btc.OutScript.decode(tx.getOutput(0).script!))).toBe(dest);
  });
});

describe('Max on Kaspa', () => {
  const me = toHex(payToAddressScript(REF.kaspa, 'kaspa'));
  const them = toHex(payToAddressScript(REF.kaspa1, 'kaspa'));
  it('one output, inputs minus fee', () => {
    const utxos = [
      { txId: '11'.repeat(32), index: 0, amount: 300_000_000n, scriptPublicKey: me },
      { txId: '22'.repeat(32), index: 0, amount: 200_000_000n, scriptPublicKey: me },
    ];
    const r = buildSweep(utxos, them, 1);
    expect(r.tx.outputs).toHaveLength(1);
    expect(r.tx.outputs[0].scriptPublicKey).toBe(them);
    expect(r.tx.outputs[0].amount + r.fee).toBe(500_000_000n);
    expect(r.fee).toBeLessThan(100_000n);
  });
  it('refuses when the fee is more than the balance', () => {
    expect(() => buildSweep([{ txId: '11'.repeat(32), index: 0, amount: 100n, scriptPublicKey: me }], them, 1)).toThrow();
  });
});
