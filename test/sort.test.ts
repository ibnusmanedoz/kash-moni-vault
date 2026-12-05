import { describe, expect, it } from 'vitest';
import { coinsFor } from '../src/core/networks';
import { parsePriceResponse } from '../src/core/prices';
import { sortByWorth } from '../src/ui/Wallet';

describe('home screen order', () => {
  const coins = coinsFor('mainnet');
  const table = parsePriceResponse({ bitcoin: { usd: 97000 }, tether: { usd: 1 }, tron: { usd: 0.25 }, ethereum: { usd: 3500 } });
  it('biggest USD value first, then unpriced balances, then empty coins in normal order', () => {
    const balances = {
      'usdt-tron': { value: 250_000_000n }, // $250
      btc: { value: 100_000n }, // 0.001 BTC = $97
      trx: { value: 10_000_000n }, // 10 TRX = $2.50
      kas: { value: 5n }, // no price in table
    };
    const ids = sortByWorth(coins, balances, table).map((c) => c.id);
    expect(ids.slice(0, 4)).toEqual(['usdt-tron', 'btc', 'trx', 'kas']);
    const rest = ids.slice(4);
    expect(rest).toEqual(coins.map((c) => c.id).filter((id) => !['usdt-tron', 'btc', 'trx', 'kas'].includes(id)));
  });
  it('without prices (testnet) coins with a balance still come first', () => {
    const ids = sortByWorth(coins, { dash: { value: 1n } }).map((c) => c.id);
    expect(ids[0]).toBe('dash');
  });
});
