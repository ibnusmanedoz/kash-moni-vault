import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { coinsFor } from '../core/networks';
import { fiatValue, formatFiat, formatUnitPrice, getPrices, loadCachedPrices, priceOf, type Fiat, type PriceState } from '../core/prices';
import type { Coin, NetworkMode } from '../core/types';

interface PricesCtx {
  state: PriceState | null;
  fiat: Fiat;
  setFiat: (f: Fiat) => void;
  mode: NetworkMode;
  refresh: () => void;
}

const Ctx = createContext<PricesCtx>({ state: null, fiat: 'usd', setFiat: () => {}, mode: 'mainnet', refresh: () => {} });

export function PricesProvider(props: { fiat: Fiat; setFiat: (f: Fiat) => void; mode: NetworkMode; children: ReactNode }) {
  const [state, setState] = useState<PriceState | null>(() => loadCachedPrices());
  const refresh = useCallback(() => {
    getPrices()
      .then((s) => s && setState(s))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 2 * 60 * 1000);
    return () => clearInterval(t);
  }, [refresh]);
  return <Ctx.Provider value={{ state, fiat: props.fiat, setFiat: props.setFiat, mode: props.mode, refresh }}>{props.children}</Ctx.Provider>;
}

export function usePrices() {
  return useContext(Ctx);
}

/** Fiat value in hundredths (cents/kobo), or undefined if unknown or on testnet. */
export function useFiatValue() {
  const { state, fiat, mode } = useContext(Ctx);
  return useCallback(
    (coin: Coin, amount: bigint): bigint | undefined => {
      if (mode === 'testnet' || !state) return undefined;
      const p = priceOf(coin, fiat, state.table);
      return p === undefined ? undefined : fiatValue(amount, coin.decimals, p);
    },
    [state, fiat, mode],
  );
}

/** "≈ $12.34", or nothing when no price is available. */
export function FiatText(props: { coin: Coin; amount: bigint; prefix?: string; className?: string }) {
  const { fiat } = usePrices();
  const v = useFiatValue()(props.coin, props.amount);
  if (v === undefined) return null;
  return <span className={props.className ?? 'fiat'}>{(props.prefix ?? '≈ ') + formatFiat(v, fiat)}</span>;
}

export function UnitPrice(props: { coin: Coin }) {
  const { state, fiat, mode } = usePrices();
  if (mode === 'testnet') return <span className="fiat">Test coins have no value</span>;
  if (!state) return <span className="fiat">Price unavailable</span>;
  const p = priceOf(props.coin, fiat, state.table);
  if (p === undefined) return <span className="fiat">Price unavailable</span>;
  const time = new Date(state.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <span className="fiat">
      1 {props.coin.symbol} = {formatUnitPrice(p, fiat)} · {state.stale ? `last price ${time}` : `updated ${time}`}
    </span>
  );
}

export function FiatSwitch() {
  const { fiat, setFiat } = usePrices();
  return (
    <div className="seg small-seg" role="group" aria-label="Display currency">
      {(['usd', 'ngn'] as Fiat[]).map((f) => (
        <button key={f} className={fiat === f ? 'on' : ''} onClick={() => setFiat(f)}>
          {f === 'usd' ? 'USD $' : 'NGN ₦'}
        </button>
      ))}
    </div>
  );
}

/** The native coin of a chain (fees are paid in it). */
export function nativeCoinOf(coin: Coin, mode: NetworkMode): Coin | undefined {
  return coinsFor(mode).find((c) => c.chain === coin.chain && !c.contract);
}

export { formatFiat };
