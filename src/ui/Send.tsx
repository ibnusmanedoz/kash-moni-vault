// SECURITY-REVIEW: send flow. Sign is enabled only after every check passes and every warning is acknowledged.
import { useEffect, useState } from 'react';
import { getAdapter } from '../chains';
import { checkSend } from '../core/safety';
import { net } from '../core/networks';
import type { Prefs } from '../core/prefs';
import type { Coin, Prepared, SendDraft, SourceAddress } from '../core/types';
import { fingerprintStatus, withSeed, withSeedByFingerprint } from '../core/wallet';
import { AddressText, ErrorBox, ExternalLink, PasswordField, Screen } from './components';
import { fmt, parseAmount } from './format';
import { FiatText, nativeCoinOf } from './fiat';
import { ScanQr } from './ScanQr';
import { parsePaymentQr, schemeMismatch } from '../core/payuri';
import { evmNet, isEvm } from '../core/networks';
import { formatUnits } from 'viem';

type Step = 'form' | 'preparing' | 'confirm' | 'sending' | 'done';

function sameAddress(a: string, b: string): boolean {
  const n = (s: string) => (s.startsWith('0x') ? s.toLowerCase() : s.trim());
  return n(a) === n(b);
}

export function Send(props: {
  coin: Coin;
  prefs: Prefs;
  from: string;
  sources: SourceAddress[];
  balance: bigint | null;
  onBack: () => void;
  onSent: (chain: string, to: string) => void;
}) {
  const { coin, prefs } = props;
  const adapter = getAdapter(coin.chain, prefs.mode, prefs.tonVersion);
  const known = prefs.known[coin.chain] ?? [];
  const [step, setStep] = useState<Step>('form');
  const [to, setTo] = useState('');
  const [amountText, setAmountText] = useState('');
  const [memo, setMemo] = useState('');
  const [feeLevel, setFeeLevel] = useState<SendDraft['feeLevel']>('normal');
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [acks, setAcks] = useState<boolean[]>([]);
  const [password, setPassword] = useState('');
  const [result, setResult] = useState<string>('');
  const [max, setMax] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  /** Android: fingerprint unlock/signing is set up. */
  const [bioReady, setBioReady] = useState(false);
  useEffect(() => {
    let live = true;
    fingerprintStatus().then((b) => live && setBioReady(b.ready));
    return () => {
      live = false;
    };
  }, []);

  /** Fills the form from a scanned QR. Nothing is sent; Review runs every check as usual. */
  const applyScan = (text: string) => {
    setScanning(false);
    setError(null);
    setScanNote(null);
    let p;
    try {
      p = parsePaymentQr(text);
    } catch (e: any) {
      return setError(e.message);
    }
    const chainId = isEvm(coin.chain) ? evmNet(prefs.mode, coin.chain).chainId : undefined;
    const mismatch = schemeMismatch(p, coin.chain, chainId);
    if (mismatch) return setError(mismatch);
    if (p.token && (!coin.contract || p.token.toLowerCase() !== coin.contract.toLowerCase())) {
      return setError('This QR code asks for a different token than the one you are sending.');
    }
    if (coin.contract && p.scheme === 'ethereum' && !p.token && p.amountUnits !== undefined) {
      return setError(`This QR code asks for the network coin, not ${coin.symbol}.`);
    }
    setTo(p.address);
    const filled: string[] = ['address'];
    let amount: string | undefined;
    if (p.amountDecimal) amount = p.amountDecimal;
    else if (p.amountUnits !== undefined) amount = formatUnits(p.amountUnits, coin.decimals);
    if (amount && amount !== '0') {
      setMax(false);
      setAmountText(amount);
      filled.push('amount');
    }
    if (p.memo && coin.chain === 'ton') {
      setMemo(p.memo.slice(0, 120));
      filled.push('memo');
    }
    setScanNote(`Filled from QR: ${filled.join(', ')}. Check them before you continue.`);
  };

  const review = async () => {
    setError(null);
    let amount: bigint;
    if (max) {
      // Exact amount is worked out by the adapter once the fee is known.
      if (props.balance !== null && props.balance <= 0n) return setError(`You have no ${coin.symbol} to send.`);
      amount = props.balance ?? 1n;
    } else {
      try {
        amount = parseAmount(amountText, coin.decimals);
      } catch (e: any) {
        return setError(e.message);
      }
    }
    const target = to.trim();
    const check = checkSend({
      chain: coin.chain,
      to: target,
      validAddress: adapter.validateAddress(target),
      ownAddresses: props.sources.map((s) => s.address).concat(props.from),
      knownAddresses: known,
      amount,
      balance: props.balance,
    });
    if (check.errors.length) return setError(check.errors.join(' '));
    setStep('preparing');
    try {
      const p = await adapter.prepare({ coin, from: props.from, sources: props.sources, to: target, amount, memo: memo || undefined, feeLevel, max });
      // The preview is read from the built transaction. It must match what the user asked for.
      const amountOk = max ? p.preview.amount > 0n && (props.balance === null || p.preview.amount <= props.balance) : p.preview.amount === amount;
      if (!sameAddress(p.preview.to, target) || !amountOk) {
        throw new Error('Safety stop: the built transaction does not match your input. Nothing was sent.');
      }
      setPrepared(p);
      const all = [...check.warnings, ...p.preview.notes.filter((n) => n.startsWith('Warning'))];
      setWarnings(all);
      setAcks(all.map(() => false));
      setStep('confirm');
    } catch (e: any) {
      setError(e?.shortMessage ?? e?.message ?? 'Could not build the transaction');
      setStep('form');
    }
  };

  /** Signs with the password, or (useFingerprint) with the vault key the Keystore releases after a fingerprint prompt. */
  const sign = async (useFingerprint = false) => {
    if (!prepared) return;
    setError(null);
    setStep('sending');
    try {
      const hash = useFingerprint
        ? await withSeedByFingerprint((seed) => adapter.signAndBroadcast(prepared, seed))
        : await withSeed(password, (seed) => adapter.signAndBroadcast(prepared, seed));
      setPassword('');
      setResult(hash);
      props.onSent(coin.chain, prepared.preview.to);
      setStep('done');
    } catch (e: any) {
      // A cancelled fingerprint prompt is not a failed send: stay on the confirmation screen quietly.
      if (e?.code === 'CANCELED') {
        setStep('confirm');
        return;
      }
      fingerprintStatus().then((b) => setBioReady(b.ready));
      setError(e?.shortMessage ?? e?.message ?? 'Sending failed');
      setStep('confirm');
    }
  };

  if (scanning) return <ScanQr onResult={applyScan} onClose={() => setScanning(false)} />;

  if (step === 'done') {
    const link = result.startsWith('seqno:') ? adapter.explorerAddress(props.from) : adapter.explorerTx(result);
    return (
      <Screen title="Sent" onBack={props.onBack}>
        <div className="ok">Transaction broadcast to {net(prefs.mode, coin.chain).label}.</div>
        <p className="small muted">Reference</p>
        <code className="addr">{result}</code>
        <ExternalLink href={link}>
          View on explorer
        </ExternalLink>
        <button className="primary" onClick={props.onBack}>
          Done
        </button>
      </Screen>
    );
  }

  const feeCoin = nativeCoinOf(coin, prefs.mode);
  let typed: bigint | null = null;
  try {
    typed = amountText.trim() ? parseAmount(amountText, coin.decimals) : null;
  } catch {
    typed = null;
  }

  if ((step === 'confirm' || step === 'sending') && prepared) {
    const p = prepared.preview;
    const allAcked = acks.every(Boolean);
    return (
      <Screen title="Confirm send" onBack={step === 'sending' ? undefined : () => setStep('form')}>
        <dl className="confirm">
          <dt>Network</dt>
          <dd className="network">{p.network}</dd>
          <dt>To</dt>
          <dd>
            <AddressText address={p.to} />
          </dd>
          <dt>Amount</dt>
          <dd className="big">
            {fmt(p.amount, p.amountDecimals, p.amountDecimals)} {p.amountSymbol}
            <FiatText coin={coin} amount={p.amount} className="fiat-line" />
          </dd>
          <dt>Network fee (max)</dt>
          <dd>
            {fmt(p.fee, p.feeDecimals, p.feeDecimals)} {p.feeSymbol}
            {feeCoin && <FiatText coin={feeCoin} amount={p.fee} className="fiat-line" />}
          </dd>
          {p.amountSymbol === p.feeSymbol && (
            <>
              <dt>Total (max)</dt>
              <dd>
                {fmt(p.amount + p.fee, p.amountDecimals, p.amountDecimals)} {p.amountSymbol}
                <FiatText coin={coin} amount={p.amount + p.fee} className="fiat-line" />
              </dd>
            </>
          )}
          {p.memo && (
            <>
              <dt>Memo</dt>
              <dd>{p.memo}</dd>
            </>
          )}
        </dl>
        {p.notes.filter((n) => !n.startsWith('Warning')).map((n, i) => (
          <p key={i} className="small muted">
            {n}
          </p>
        ))}
        {warnings.map((w, i) => (
          <label key={i} className={`check warnbox ${w.startsWith('DANGER') ? 'danger' : ''}`}>
            <input type="checkbox" checked={acks[i]} onChange={(e) => setAcks(acks.map((a, j) => (j === i ? e.target.checked : a)))} />
            {w}
          </label>
        ))}
        <PasswordField label="Password to sign" value={password} onChange={setPassword} onEnter={() => allAcked && password && sign()} />
        {bioReady && (
          <p className="small muted center">Or confirm with your fingerprint instead of the password.</p>
        )}
        <ErrorBox error={error} />
        <button className="primary danger-btn" disabled={!allAcked || !password || step === 'sending'} onClick={() => sign()}>
          {step === 'sending' ? 'Signing and sending...' : 'Sign and send'}
        </button>
        {bioReady && (
          <button className="secondary danger-btn" disabled={!allAcked || step === 'sending'} onClick={() => sign(true)}>
            {step === 'sending' ? 'Signing and sending...' : 'Sign and send with fingerprint'}
          </button>
        )}
        <p className="small muted center">Sent transactions cannot be reversed.</p>
      </Screen>
    );
  }

  return (
    <Screen title={`Send ${coin.symbol}`} onBack={props.onBack}>
      <div className="network-banner">
        Network: <b>{net(prefs.mode, coin.chain).label}</b>
      </div>
      <div className="field">
        <span>
          Receiving address
          <button type="button" className="link balance-link" onClick={() => setScanning(true)}>
            Scan QR
          </button>
        </span>
        <div className="amount-row">
          <textarea rows={2} value={to} autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(e) => setTo(e.target.value)} />
          <button type="button" className="max-btn qr-btn" onClick={() => setScanning(true)} aria-label="Scan QR code">
            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3z" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M14 14h3v3h-3zM18 18h3v3h-3zM18 14h3M14 18v3" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
        </div>
        {scanNote && <span className="small ok-text">{scanNote}</span>}
      </div>
      <div className="field">
        <span>
          Amount ({coin.symbol})
          {props.balance !== null && (
            <button type="button" className="link balance-link" onClick={() => setMax(true)} title="Tap to send everything">
              Balance: {fmt(props.balance, coin.decimals, coin.decimals)}
            </button>
          )}
        </span>
        <div className="amount-row">
          {max ? (
            <div className="max-pill">
              All available {coin.symbol}
              <small>{coin.contract ? 'whole token balance' : 'network fee is taken out'}</small>
            </div>
          ) : (
            <input inputMode="decimal" value={amountText} autoComplete="off" onChange={(e) => setAmountText(e.target.value)} />
          )}
          <button
            type="button"
            className={`max-btn ${max ? 'on' : ''}`}
            onClick={() => {
              setMax(!max);
              setError(null);
            }}
          >
            {max ? 'Edit' : 'Max'}
          </button>
        </div>
        {max && props.balance !== null ? (
          <FiatText coin={coin} amount={props.balance} prefix="Up to ≈ " className="fiat-line" />
        ) : (
          typed !== null && <FiatText coin={coin} amount={typed} className="fiat-line" />
        )}
      </div>
      {coin.chain === 'ton' && (
        <label className="field">
          <span>Memo / comment (exchanges usually require it)</span>
          <input value={memo} maxLength={120} autoComplete="off" onChange={(e) => setMemo(e.target.value)} />
        </label>
      )}
      {coin.chain !== 'ton' && coin.chain !== 'tron' && (
        <label className="field">
          <span>Fee speed</span>
          <select value={feeLevel} onChange={(e) => setFeeLevel(e.target.value as SendDraft['feeLevel'])}>
            <option value="slow">Slow (cheaper)</option>
            <option value="normal">Normal</option>
            <option value="fast">Fast</option>
          </select>
        </label>
      )}
      <ErrorBox error={error} />
      <button className="primary" disabled={step === 'preparing'} onClick={review}>
        {step === 'preparing' ? 'Building transaction...' : 'Review'}
      </button>
    </Screen>
  );
}
