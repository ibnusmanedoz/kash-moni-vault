import { describe, expect, it } from 'vitest';
import { coinsFor } from '../src/core/networks';
import {
  allGeckoIds,
  fiatValue,
  formatFiat,
  formatUnitPrice,
  geckoIdsFor,
  parsePriceResponse,
  priceOf,
  toScaled,
} from '../src/core/prices';

describe('price math (integers only)', () => {
  it('scales prices exactly', () => {
    expect(toScaled(97123.45)).toBe(9_712_345_000_000n);
    expect(toScaled(1)).toBe(100_000_000n);
    expect(toScaled(0.00001234)).toBe(1234n);
    expect(toScaled(NaN)).toBeUndefined();
    expect(toScaled(-1)).toBeUndefined();
  });
  it('values amounts in cents', () => {
    // 0.5 BTC at $97,000 = $48,500.00
    expect(fiatValue(50_000_000n, 8, toScaled(97000)!)).toBe(4_850_000n);
    // 25 USDT (6 decimals) at $1.0002 = $25.005 -> 2500 cents (rounded down)
    expect(fiatValue(25_000_000n, 6, toScaled(1.0002)!)).toBe(2500n);
    // 1 BNB-chain USDT (18 decimals) at ₦1,600 = ₦1,600.00
    expect(fiatValue(10n ** 18n, 18, toScaled(1600)!)).toBe(160_000n);
    // huge balance stays exact
    expect(fiatValue(21_000_000n * 10n ** 8n, 8, toScaled(150_000_000)!)).toBe(3_150_000_000_000_000_00n);
  });
  it('formats USD and NGN', () => {
    expect(formatFiat(4_850_000n, 'usd')).toBe('$48,500.00');
    expect(formatFiat(160_000_05n, 'ngn')).toBe('₦160,000.05');
    expect(formatFiat(0n, 'usd')).toBe('$0.00');
    expect(formatUnitPrice(toScaled(97000.5)!, 'usd')).toBe('$97,000.50');
    expect(formatUnitPrice(toScaled(0.1234)!, 'usd')).toBe('$0.1234');
  });
});

describe('price lookup', () => {
  const table = parsePriceResponse({
    bitcoin: { usd: 97000, ngn: 150000000 },
    tether: { usd: 1, ngn: 1550 },
    gram: { usd: 1.06, ngn: 1640 },
    junk: { usd: 'x' },
  });
  it('parses and ignores junk', () => {
    expect(table.bitcoin.usd).toBe(toScaled(97000));
    expect(table.junk).toBeUndefined();
  });
  it('every USDT row uses the tether price', () => {
    for (const c of coinsFor('mainnet').filter((c) => c.symbol === 'USDT')) {
      expect(priceOf(c, 'ngn', table)).toBe(toScaled(1550));
    }
  });
  it('Gram falls back to the new id when the old one is missing', () => {
    const gram = coinsFor('mainnet').find((c) => c.id === 'gram')!;
    expect(priceOf(gram, 'usd', table)).toBe(toScaled(1.06));
  });
  it('every mainnet coin has a price id, all requested in one call', () => {
    const ids = allGeckoIds();
    for (const c of coinsFor('mainnet')) {
      expect(geckoIdsFor(c).length).toBeGreaterThan(0);
      for (const id of geckoIdsFor(c)) expect(ids).toContain(id);
    }
  });
});
