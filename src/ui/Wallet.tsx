import { useCallback, useEffect, useRef, useState } from 'react';
import { coinsFor, nativeSymbol, net } from '../core/networks';
import { fiatValue, priceOf } from '../core/prices';
import type { Prefs } from '../core/prefs';
import type { Coin, SourceAddress } from '../core/types';
import { addressKey, addressBatch, fingerprintStatus, tonLegacyKey } from '../core/wallet';
import { getAdapter } from '../chains';
import type { AddressBook } from '../platform';
import { AddressText, ErrorBox, ExternalLink, PasswordField, Qr, Screen, copyWithAutoClear } from './components';
import { fmt } from './format';
import { FiatSwitch, FiatText, UnitPrice, formatFiat, useFiatValue, usePrices } from './fiat';
import { Activity } from './Activity';

export type BalanceState = Record<string, { value?: bigint; error?: string; loading?: boolean }>;

export function visibleCoins(prefs: Prefs): Coin[] {
  return coinsFor(prefs.mode).filter((c) =>
    prefs.hidden.includes(c.id) ? false : c.visibleByDefault || prefs.shown.includes(c.id),
  );
}

/** Chains that hand out a fresh address per payment (the adapter decides; TON v5 does, v4 does not). */
function isMulti(coin: Coin, prefs: Prefs) {
  return getAdapter(coin.chain, prefs.mode, prefs.tonVersion).multiAddress;
}

export function receiveIndexOf(coin: Coin, prefs: Prefs): number {
  return isMulti(coin, prefs) ? (prefs.receiveIndex[`${prefs.mode}:${coin.chain}`] ?? 0) : 0;
}

/** Index 0 address (sends from here, receives change). */
export function addressFor(coin: Coin, prefs: Prefs, addresses: AddressBook): string {
  return addresses[addressKey(prefs.mode, coin.chain, prefs.tonVersion, 0)];
}

/** Address currently shown for receiving. */
export function receiveAddressFor(coin: Coin, prefs: Prefs, addresses: AddressBook): string {
  return addresses[addressKey(prefs.mode, coin.chain, prefs.tonVersion, receiveIndexOf(coin, prefs))];
}

/** Spare addresses already derived past the current one, so "New receive address" needs no password. */
export function spareAddresses(coin: Coin, prefs: Prefs, addresses: AddressBook): number {
  if (!isMulti(coin, prefs)) return 0;
  const from = receiveIndexOf(coin, prefs);
  let n = 0;
  while (n < 200 && addresses[addressKey(prefs.mode, coin.chain, prefs.tonVersion, from + n + 1)]) n++;
  return n;
}

/** Every address of ours that may hold this coin (0..current receive index). */
export function sourcesFor(coin: Coin, prefs: Prefs, addresses: AddressBook): SourceAddress[] {
  const top = receiveIndexOf(coin, prefs);
  const out: SourceAddress[] = [];
  for (let i = 0; i <= top; i++) {
    const a = addresses[addressKey(prefs.mode, coin.chain, prefs.tonVersion, i)];
    if (a) out.push({ index: i, address: a });
  }
  // TON: old subwallet addresses from v0.7.0/v0.7.1 still hold funds sent there; they are scanned and
  // spendable, but never shown as a receive address, and named "old address #n" in messages.
  if (coin.chain === 'ton' && prefs.mode === 'mainnet' && prefs.tonVersion === 'w5') {
    for (let n = 1; n <= prefs.tonLegacy; n++) {
      const a = addresses[tonLegacyKey(prefs.mode, n)];
      if (a) out.push({ index: n, address: a, keyIndex: 0, subwallet: n, label: `old address #${n}` });
    }
  }
  return out;
}

export function useBalances(prefs: Prefs, addresses: AddressBook, onDiscovered: (key: string, index: number) => void) {
  const [balances, setBalances] = useState<BalanceState>({});
  const discovering = useRef(false);
  const lastDiscovery = useRef(0);

  const refresh = useCallback(() => {
    const coins = visibleCoins(prefs);
    setBalances((b) => Object.fromEntries(coins.map((c) => [c.id, { ...b[c.id], loading: true }])));
    for (const c of coins) {
      const adapter = getAdapter(c.chain, prefs.mode, prefs.tonVersion);
      const srcs = sourcesFor(c, prefs, addresses).map((s) => s.address);
      // TON asks toncenter for all our addresses in one request; other chains answer one by one.
      (adapter.getBalances ? adapter.getBalances(c, srcs) : Promise.all(srcs.map((a) => adapter.getBalance(c, a))))
        .then((vals) => setBalances((b) => ({ ...b, [c.id]: { value: vals.reduce((x, y) => x + y, 0n) } })))
        .catch((e) => setBalances((b) => ({ ...b, [c.id]: { value: b[c.id]?.value, error: shortError(e) } })));
    }
    // After a restore, funds may sit on later receive addresses. Look a few ahead and move up if used.
    if (!discovering.current && Date.now() - lastDiscovery.current > 60000) {
      discovering.current = true;
      lastDiscovery.current = Date.now();
      const multi = coins.filter((c) => isMulti(c, prefs));
      Promise.all(
        multi.map(async (c) => {
          const adapter = getAdapter(c.chain, prefs.mode, prefs.tonVersion);
          const cur = receiveIndexOf(c, prefs);
          const lookahead = adapter.discoveryLookahead ?? 3;
          let found = -1;
          for (let i = cur + 1; i <= cur + lookahead; i++) {
            const a = addresses[addressKey(prefs.mode, c.chain, prefs.tonVersion, i)];
            if (a && (await adapter.hasHistory?.(a).catch(() => false))) found = i;
          }
          if (found > cur) onDiscovered(`${prefs.mode}:${c.chain}`, found);
        }),
      ).finally(() => (discovering.current = false));
    }
  }, [prefs, addresses, onDiscovered]);

  useEffect(() => {
    refresh();
    // Balances also refresh by themselves: when the app comes back to the screen (the phone was
    // unlocked, another app was open), when the network comes back, and every 20 seconds while
    // the wallet is on screen - so money that arrives shows up without pulling to refresh.
    const again = () => {
      if (document.visibilityState !== 'hidden') refresh();
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    window.addEventListener('online', again);
    const timer = setInterval(again, 20000);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
      window.removeEventListener('online', again);
      clearInterval(timer);
    };
  }, [refresh]);
  return { balances, refresh };
}

function shortError(e: any): string {
  const m = String(e?.shortMessage ?? e?.message ?? e);
  return m.length > 80 ? m.slice(0, 80) + '...' : m;
}

/**
 * Coins holding money first, biggest USD value at the top (whatever the display currency).
 * Then coins with a balance but no price, then empty coins in their usual order.
 */
export function sortByWorth(coins: Coin[], balances: BalanceState, table?: import('../core/prices').PriceTable): Coin[] {
  const rank = coins.map((c, i) => {
    const bal = balances[c.id]?.value ?? 0n;
    const p = table ? priceOf(c, 'usd', table) : undefined;
    const usd = bal > 0n && p !== undefined ? fiatValue(bal, c.decimals, p) : -1n;
    return { c, i, usd, has: bal > 0n };
  });
  rank.sort((a, b) => (a.usd === b.usd ? 0 : a.usd > b.usd ? -1 : 1) || Number(b.has) - Number(a.has) || a.i - b.i);
  return rank.map((r) => r.c);
}

function badgeText(c: Coin): string {
  return c.symbol.replace(/^t/, '').slice(0, 4);
}

export function Home(props: {
  prefs: Prefs;
  addresses: AddressBook;
  balances: BalanceState;
  onRefresh: () => void;
  onOpen: (coinId: string) => void;
  onSettings: () => void;
  onLock: () => void;
  /** Extension popup only: open the wallet in a full browser tab so it stays open. */
  onOpenTab?: () => void;
}) {
  const value = useFiatValue();
  const { fiat, state } = usePrices();
  const coins = sortByWorth(visibleCoins(props.prefs), props.balances, props.prefs.mode === 'mainnet' ? state?.table : undefined);
  let total = 0n;
  let priced = 0;
  for (const c of coins) {
    const b = props.balances[c.id]?.value;
    const v = b !== undefined ? value(c, b) : undefined;
    if (v !== undefined) {
      total += v;
      priced++;
    }
  }
  return (
    <Screen
      title="KASH MONI VAULT"
      right={
        <>
          {props.onOpenTab && (
            <button className="icon" onClick={props.onOpenTab} aria-label="Open in full tab" title="Open in a full tab">
              ⧉
            </button>
          )}
          <button className="icon" onClick={props.onRefresh} aria-label="Refresh">
            ↻
          </button>
          <button className="icon" onClick={props.onSettings} aria-label="Settings">
            ⚙
          </button>
          <button className="icon" onClick={props.onLock} aria-label="Lock">
            🔒
          </button>
        </>
      }
    >
      {props.prefs.mode === 'testnet' ? (
        <div className="testnet">TESTNET MODE: coins here have no value</div>
      ) : (
        <div className="total-card">
          <span className="muted small">Total balance</span>
          <span className="total">{priced ? formatFiat(total, fiat) : state ? '...' : 'Prices unavailable'}</span>
          <FiatSwitch />
          {state?.stale && <span className="small muted">Showing last known prices</span>}
        </div>
      )}
      <ul className="coins">
        {coins.map((c) => {
          const b = props.balances[c.id];
          return (
            <li key={c.id}>
              <button className="coin" onClick={() => props.onOpen(c.id)}>
                <span className={`badge ${c.contract ? 'token' : ''} chain-${c.chain}`}>
                  {badgeText(c)}
                  {c.contract && <i className={`chain-dot chain-${c.chain}`} />}
                </span>
                <span className="coin-name">
                  {c.contract ? 'Tether USD' : c.name}
                  <small>{net(props.prefs.mode, c.chain).label}</small>
                </span>
                <span className="coin-bal">
                  <span>
                    {b?.value !== undefined ? fmt(b.value, c.decimals) : b?.loading ? '...' : '-'} <em>{c.symbol}</em>
                  </span>
                  <small>{b?.error ? 'error' : b?.value !== undefined ? <FiatText coin={c} amount={b.value} prefix="" className="" /> : ''}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="small muted center">Hide or show coins in Settings.</p>
    </Screen>
  );
}

export function CoinView(props: {
  coin: Coin;
  prefs: Prefs;
  addresses: AddressBook;
  balance?: { value?: bigint; error?: string };
  onBack: () => void;
  onSend: () => void;
  onNewAddress: () => void;
  /** Derives more receive addresses (password, or null = fingerprint prompt on Android); resolves once they are in the book. */
  onMoreAddresses: (password: string | null) => Promise<void>;
}) {
  const { coin, prefs } = props;
  const adapter = getAdapter(coin.chain, prefs.mode, prefs.tonVersion);
  const index = receiveIndexOf(coin, prefs);
  const address = receiveAddressFor(coin, prefs, props.addresses) ?? '';
  const canNew = adapter.multiAddress && !!props.addresses[addressKey(prefs.mode, coin.chain, prefs.tonVersion, index + 1)];
  const [copied, setCopied] = useState(false);
  const [askPw, setAskPw] = useState(false);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Android: fingerprint prompt can stand in for the password. */
  const [bioReady, setBioReady] = useState(false);
  useEffect(() => {
    let live = true;
    fingerprintStatus().then((b) => live && setBioReady(b.ready));
    return () => {
      live = false;
    };
  }, [askPw]);
  const network = net(prefs.mode, coin.chain).label;
  const spare = adapter.multiAddress ? spareAddresses(coin, prefs, props.addresses) : 0;
  /** password: the typed password, or null to ask for a fingerprint. */
  const submitPw = async (password: string | null) => {
    if (busy || (password !== null && !password)) return;
    setBusy(true);
    setErr(null);
    try {
      await props.onMoreAddresses(password);
      setPw('');
      setAskPw(false);
    } catch (e: any) {
      if (e?.code === 'CANCELED') return;
      if (e?.code === 'KEY_INVALID') fingerprintStatus().then((b) => setBioReady(b.ready));
      setErr(String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen title={coin.contract ? `USDT · ${network}` : coin.name} onBack={props.onBack}>
      <div className="balance-big">
        {props.balance?.value !== undefined ? fmt(props.balance.value, coin.decimals) : '-'} <span>{coin.symbol}</span>
      </div>
      <div className="center fiat-block">
        {props.balance?.value !== undefined && <FiatText coin={coin} amount={props.balance.value} className="fiat-big" />}
        <UnitPrice coin={coin} />
      </div>
      {props.balance?.error && <div className="error small">Balance unavailable: {props.balance.error}</div>}
      <div className="network-banner center">
        Receive {coin.symbol} on <b>{network}</b> only
      </div>
      {coin.contract && (
        <p className="small muted center">
          Token address on {network}. Network fees are paid in {nativeSymbol(coin.chain)}, so keep a little {nativeSymbol(coin.chain)} here too.
        </p>
      )}
      {coin.chain === 'ton' && (
        <p className="small muted center">
          Wallet version: {prefs.tonVersion === 'w5' ? 'W5' : 'v4R2'}.
          {prefs.tonVersion === 'w5'
            ? ' Every address below is its own account with its own key, derived from your one phrase. On-chain they look like separate wallets: no shared public key, no link between them.'
            : ' v4R2 has a single address - switch to W5 in Settings to hand out a fresh one per payment.'}
        </p>
      )}
      <div className="center">
        <Qr value={address} />
      </div>
      {adapter.multiAddress && (
        <p className="small muted center">
          Address #{index}
          {index > 0 && ' · your earlier addresses still work'}
          {spare > 0 ? ` · ${spare} spare` : ''}
        </p>
      )}
      {coin.chain === 'ton' && prefs.mode === 'mainnet' && prefs.tonVersion === 'w5' && prefs.tonLegacy > 0 && (
        <p className="small muted center">
          Your old address{prefs.tonLegacy > 1 ? `es #1–#${prefs.tonLegacy}` : ' #1'} from the earlier version{' '}
          {prefs.tonLegacy > 1 ? 'are' : 'is'} still watched and can still be spent.
        </p>
      )}
      <div className="addr-box">
        <AddressText address={address} />
      </div>
      <div className="row">
        <button
          className="secondary"
          onClick={async () => {
            await copyWithAutoClear(address);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? 'Copied (clears in 60s)' : 'Copy address'}
        </button>
        {address && <ExternalLink href={adapter.explorerAddress(address)}>Explorer</ExternalLink>}
      </div>
      {!address && (
        <div className="error small">Address unavailable. Lock the vault (🔒) and unlock it to rebuild the addresses.</div>
      )}
      {adapter.multiAddress && canNew && (
        <button className="secondary" onClick={props.onNewAddress}>
          New receive address
        </button>
      )}
      {adapter.multiAddress && !canNew && !askPw && (
        <button className="secondary" onClick={() => setAskPw(true)}>
          Get more receive addresses
        </button>
      )}
      {adapter.multiAddress && askPw && (
        <>
          <p className="small muted center">
            That was the last spare address. Enter your password once and the vault makes {addressBatch(coin.chain)} more from your
            recovery phrase - then tap "New receive address" as often as you like.
          </p>
          <PasswordField label="Password" value={pw} onChange={setPw} autoFocus onEnter={() => submitPw(pw)} />
          <ErrorBox error={err} />
          <div className="row">
            <button
              className="secondary"
              onClick={() => {
                setAskPw(false);
                setPw('');
                setErr(null);
              }}
            >
              Cancel
            </button>
            <button className="primary" disabled={busy || !pw} onClick={() => submitPw(pw)}>
              {busy ? 'Making addresses...' : `Make ${addressBatch(coin.chain)} more`}
            </button>
          </div>
          {bioReady && (
            <button className="secondary" disabled={busy} onClick={() => submitPw(null)}>
              {busy ? 'Making addresses...' : 'Use fingerprint instead'}
            </button>
          )}
        </>
      )}
      {!adapter.multiAddress && !coin.contract && (
        <p className="small muted center">
          {network} uses one permanent address per wallet.
          {coin.chain === 'ton' && prefs.tonVersion === 'v4' ? ' Switch to wallet W5 in Settings to hand out a fresh address per payment.' : ''}
        </p>
      )}
      <button className="primary" onClick={props.onSend}>
        Send {coin.symbol}
      </button>
      <Activity
        coin={coin}
        adapter={adapter}
        addresses={sourcesFor(coin, prefs, props.addresses).map((s) => s.address)}
        mode={prefs.mode}
        refreshKey={props.balance?.value !== undefined ? Number(props.balance.value % 1000003n) : 0}
      />
    </Screen>
  );
}
