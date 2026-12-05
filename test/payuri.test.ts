import { describe, expect, it } from 'vitest';
import { parsePaymentQr, schemeMismatch } from '../src/core/payuri';
import { REF, TEST_MNEMONIC } from './fixtures';

describe('scanned QR contents', () => {
  it('plain addresses pass through', () => {
    expect(parsePaymentQr(` ${REF.btc} `)).toEqual({ address: REF.btc });
    expect(parsePaymentQr(REF.tron).address).toBe(REF.tron);
  });
  it('BIP21 bitcoin with amount and message', () => {
    expect(parsePaymentQr(`bitcoin:${REF.btc}?amount=0.0015&message=Rent`)).toMatchObject({
      scheme: 'bitcoin',
      address: REF.btc,
      amountDecimal: '0.0015',
      memo: 'Rent',
    });
  });
  it('dash: and tron: links', () => {
    expect(parsePaymentQr(`dash:${REF.dash0}?amount=1.5`)).toMatchObject({ scheme: 'dash', address: REF.dash0, amountDecimal: '1.5' });
    expect(parsePaymentQr(`tron:${REF.tron}`)).toMatchObject({ scheme: 'tron', address: REF.tron });
  });
  it('kaspa keeps its prefix', () => {
    expect(parsePaymentQr(`${REF.kaspa}?amount=12`)).toMatchObject({ address: REF.kaspa, amountDecimal: '12' });
  });
  it('ton://transfer with nanogram amount and memo', () => {
    const p = parsePaymentQr('ton://transfer/UQAbc_def-123?amount=1500000000&text=deposit%2042');
    expect(p).toMatchObject({ scheme: 'ton', address: 'UQAbc_def-123', amountUnits: 1_500_000_000n, memo: 'deposit 42' });
  });
  it('ERC-681 native and token transfer', () => {
    expect(parsePaymentQr(`ethereum:${REF.evm}@56?value=1000000000000000000`)).toMatchObject({
      address: REF.evm,
      chainId: 56,
      amountUnits: 10n ** 18n,
    });
    const t = parsePaymentQr(`ethereum:0x55d398326f99059fF775485246999027B3197955@56/transfer?address=${REF.evm}&uint256=5000000000000000000`);
    expect(t).toMatchObject({ address: REF.evm, token: '0x55d398326f99059fF775485246999027B3197955', chainId: 56, amountUnits: 5n * 10n ** 18n });
  });
  it('rejects non-address content (and never treats a seed phrase as an address)', () => {
    expect(() => parsePaymentQr(TEST_MNEMONIC)).toThrow();
    expect(() => parsePaymentQr('')).toThrow();
  });
  it('flags a QR for a different chain', () => {
    expect(schemeMismatch(parsePaymentQr(`bitcoin:${REF.btc}`), 'eth')).toContain('BITCOIN');
    expect(schemeMismatch(parsePaymentQr(`bitcoin:${REF.btc}`), 'btc')).toBeNull();
    expect(schemeMismatch(parsePaymentQr(`ethereum:${REF.evm}@56`), 'eth', 1)).toContain('chain 56');
    expect(schemeMismatch(parsePaymentQr(REF.evm), 'tron')).toBeNull(); // plain address: validated later
  });
});
