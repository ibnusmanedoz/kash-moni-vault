import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fromHex, toHex } from '../src/core/bytes';
import {
  addressFromPrivateKey,
  buildTransfer,
  decodeAddress,
  encodeAddress,
  payToAddressScript,
  sigHash,
  signTx,
  storageMass,
  submitBody,
  txId,
  type KaspaTx,
} from '../src/chains/kaspaCore';
import { REF } from './fixtures';
import okx from './kaspa-okx-reference.json';

// okx = a transaction built and signed by the OKX js-wallet-sdk Kaspa module (independent implementation).

describe('kaspa address', () => {
  it('matches the OKX implementation for the test key', () => {
    expect(addressFromPrivateKey(fromHex(REF.kaspaPriv), 'kaspa')).toBe(REF.kaspa);
  });
  it('round-trips through decode', () => {
    const d = decodeAddress(REF.kaspa, 'kaspa');
    expect(d.version).toBe(0);
    expect(toHex(d.payload)).toBe(REF.kaspaXOnly);
    expect(encodeAddress(d.payload, 'kaspa')).toBe(REF.kaspa);
  });
  it('rejects a changed character, wrong prefix and mixed case', () => {
    const bad = REF.kaspa.slice(0, -1) + (REF.kaspa.endsWith('q') ? 'p' : 'q');
    expect(() => decodeAddress(bad, 'kaspa')).toThrow('checksum');
    expect(() => decodeAddress(REF.kaspa, 'kaspatest')).toThrow('prefix');
    expect(() => decodeAddress('kaspa:QQd6e65yefepe9wk0m9vuxdufxd80sphy67gwwd0vdaumzdt4tc9s3qt0lqeh', 'kaspa')).toThrow();
  });
  it('testnet addresses use the kaspatest prefix', () => {
    const t = encodeAddress(fromHex(REF.kaspaXOnly), 'kaspatest');
    expect(t.startsWith('kaspatest:')).toBe(true);
    expect(() => decodeAddress(t, 'kaspatest')).not.toThrow();
  });
  it('builds the same output scripts as OKX', () => {
    expect(toHex(payToAddressScript(okx.to, 'kaspa'))).toBe(okx.msg.transaction.outputs[0].scriptPublicKey.scriptPublicKey);
    expect(toHex(payToAddressScript(okx.from, 'kaspa'))).toBe(okx.msg.transaction.outputs[1].scriptPublicKey.scriptPublicKey);
  });
});

function okxAsTx(): KaspaTx {
  const fromScript = toHex(payToAddressScript(okx.from, 'kaspa'));
  const amounts = [150000000n, 90000000n];
  return {
    inputs: okx.msg.transaction.inputs.map((i: any, n: number) => ({
      txId: i.previousOutpoint.transactionId,
      index: i.previousOutpoint.index,
      amount: amounts[n],
      scriptPublicKey: fromScript,
    })),
    outputs: okx.msg.transaction.outputs.map((o: any) => ({
      amount: BigInt(o.amount),
      scriptPublicKey: o.scriptPublicKey.scriptPublicKey,
    })),
  };
}

describe('kaspa sighash and signing', () => {
  const tx = okxAsTx();
  const pub = fromHex(REF.kaspaXOnly);

  it('OKX signatures verify against our sighash (same sighash algorithm)', () => {
    okx.msg.transaction.inputs.forEach((input: any, i: number) => {
      const script = fromHex(input.signatureScript);
      expect(script[0]).toBe(0x41);
      expect(script[65]).toBe(0x01);
      expect(schnorr.verify(script.slice(1, 65), sigHash(tx, i), pub)).toBe(true);
    });
  });
  it('our signatures verify', () => {
    const scripts = signTx(tx, fromHex(REF.kaspaPriv));
    scripts.forEach((s, i) => expect(schnorr.verify(fromHex(s).slice(1, 65), sigHash(tx, i), pub)).toBe(true));
  });
  it('a different output changes the sighash', () => {
    const changed = { ...tx, outputs: [{ ...tx.outputs[0], amount: tx.outputs[0].amount + 1n }, tx.outputs[1]] };
    expect(toHex(sigHash(changed, 0))).not.toBe(toHex(sigHash(tx, 0)));
  });
  it('transaction id matches OKX', () => {
    expect(txId(tx)).toBe(okx.txid);
  });
  it('submit body keeps exact integer amounts', () => {
    const big: KaspaTx = { inputs: tx.inputs, outputs: [{ amount: 2_870_000_000_000_000_001n, scriptPublicKey: tx.outputs[0].scriptPublicKey }] };
    const body = submitBody(big, ['aa', 'bb']);
    expect(body).toContain('"amount":2870000000000000001');
    expect(JSON.parse(body).transaction.inputs).toHaveLength(2);
  });
});

describe('kaspa coin selection', () => {
  const me = toHex(payToAddressScript(REF.kaspa, 'kaspa'));
  const them = toHex(payToAddressScript(okx.to, 'kaspa'));
  const utxos = [
    { txId: '11'.repeat(32), index: 0, amount: 500_000_000n, scriptPublicKey: me },
    { txId: '22'.repeat(32), index: 1, amount: 300_000_000n, scriptPublicKey: me },
  ];
  it('pays amount, fee and change exactly', () => {
    const r = buildTransfer(utxos, them, 400_000_000n, me, 1);
    const inSum = r.tx.inputs.reduce((s, i) => s + i.amount, 0n);
    const outSum = r.tx.outputs.reduce((s, o) => s + o.amount, 0n);
    expect(r.tx.outputs[0]).toEqual({ amount: 400_000_000n, scriptPublicKey: them });
    expect(inSum - outSum).toBe(r.fee);
    expect(r.fee).toBeGreaterThan(0n);
    expect(r.fee).toBeLessThan(100_000n);
  });
  it('drops tiny change into the fee and reports it', () => {
    const r = buildTransfer([utxos[0]], them, 490_000_000n, me, 1);
    expect(r.tx.outputs).toHaveLength(1);
    expect(r.changeDropped).toBeGreaterThan(0n);
  });
  it('refuses when funds are short', () => {
    expect(() => buildTransfer(utxos, them, 900_000_000n, me, 1)).toThrow('Not enough');
  });
  it('refuses dust that breaks storage-mass rules', () => {
    expect(() => buildTransfer(utxos, them, 1_000n, me, 1)).toThrow();
  });
  it('storage mass is zero for one-in one-out of equal value', () => {
    expect(storageMass([100_000_000n], [100_000_000n])).toBe(0n);
  });
});
