import { useEffect, useState } from 'react';
import type { ChainAdapter, Coin, HistoryItem } from '../core/types';
import { net } from '../core/networks';
import type { NetworkMode } from '../core/types';
import { ExternalLink } from './components';
import { FiatText } from './fiat';
import { fmt, short } from './format';

function when(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? `Today ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export function Activity(props: { coin: Coin; adapter: ChainAdapter; addresses: string[]; mode: NetworkMode; refreshKey: number }) {
  const { coin, adapter } = props;
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = props.addresses.join(',');

  useEffect(() => {
    if (!adapter.getHistory || !props.addresses.length) return;
    let live = true;
    setError(null);
    adapter
      .getHistory(coin, props.addresses)
      .then((r) => live && setItems(r))
      .catch((e) => live && setError(String(e?.message ?? e).slice(0, 120)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin.id, key, adapter, props.refreshKey]);

  const explorerLink = (
    <ExternalLink href={adapter.explorerAddress(props.addresses[0])}>View full history on the explorer</ExternalLink>
  );

  if (!adapter.getHistory) {
    return (
      <section className="content-section">
        <h2>Activity</h2>
        <p className="small muted">{net(props.mode, coin.chain).label} has no free history service, so activity opens in the block explorer.</p>
        {explorerLink}
      </section>
    );
  }

  return (
    <section className="content-section">
      <h2>Activity</h2>
      {error && <p className="small muted">Could not load activity ({error}).</p>}
      {!error && items === null && <p className="small muted">Loading...</p>}
      {items && items.length === 0 && <p className="small muted">No transactions yet.</p>}
      {items && items.length > 0 && (
        <ul className="activity">
          {items.map((h) => (
            <li key={h.hash}>
              <a href={adapter.explorerTx(h.hash)} target={__PLATFORM__ === 'android' ? undefined : '_blank'} rel="noreferrer noopener">
                <span className={`act-icon ${h.direction === 'in' ? 'in' : 'out'}`}>{h.direction === 'in' ? '↓' : h.direction === 'out' ? '↑' : '↺'}</span>
                <span className="act-main">
                  <span>
                    {h.direction === 'in' ? 'Received' : h.direction === 'out' ? 'Sent' : 'To yourself'}
                    {h.status === 'pending' && <span className="tag">pending</span>}
                    {h.status === 'failed' && <span className="tag failed">failed</span>}
                  </span>
                  <small>
                    {[when(h.time), h.counterparty ? `${h.direction === 'in' ? 'from' : 'to'} ${short(h.counterparty, 5)}` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                <span className={`act-amt ${h.direction === 'in' ? 'in' : ''}`}>
                  {h.direction === 'in' ? '+' : h.direction === 'out' ? '−' : ''}
                  {fmt(h.amount, coin.decimals)} {coin.symbol}
                  <small>
                    <FiatText coin={coin} amount={h.amount} prefix="" className="" />
                  </small>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {explorerLink}
    </section>
  );
}
