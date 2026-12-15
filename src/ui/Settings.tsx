import { useEffect, useState } from 'react';
import { coinsFor } from '../core/networks';
import { LOCK_AFTER_OPTIONS, lockAfterLabel, type Prefs } from '../core/prefs';
import { changePassword, disableFingerprint, enableFingerprint, fingerprintStatus, revealMnemonic, resetWallet } from '../core/wallet';
import type { BiometricInfo } from '../platform';
import { checkPasswordStrength } from '../core/vault';
import { ErrorBox, PasswordField, Screen } from './components';


export function Settings(props: { prefs: Prefs; onChange: (p: Prefs) => void; onBack: () => void; onReset: () => void }) {
  const { prefs } = props;
  const [panel, setPanel] = useState<'main' | 'reveal' | 'password' | 'reset'>('main');
  const coins = coinsFor(prefs.mode);

  if (panel === 'reveal') return <Reveal onBack={() => setPanel('main')} />;
  if (panel === 'password') return <ChangePassword onBack={() => setPanel('main')} />;
  if (panel === 'reset') return <Reset onBack={() => setPanel('main')} onReset={props.onReset} />;

  const isVisible = (id: string, def: boolean) => (prefs.hidden.includes(id) ? false : def || prefs.shown.includes(id));
  const toggle = (id: string, def: boolean) => {
    const vis = isVisible(id, def);
    props.onChange({
      ...prefs,
      hidden: vis ? [...prefs.hidden, id] : prefs.hidden.filter((x) => x !== id),
      shown: vis ? prefs.shown.filter((x) => x !== id) : [...prefs.shown, id],
    });
  };

  return (
    <Screen title="Settings" onBack={props.onBack}>
      <h2>Coins shown</h2>
      <ul className="toggles">
        {coins.map((c) => (
          <li key={c.id}>
            <label className="check">
              <input type="checkbox" checked={isVisible(c.id, c.visibleByDefault)} onChange={() => toggle(c.id, c.visibleByDefault)} />
              {c.name} <small className="muted">{c.symbol}</small>
            </label>
          </li>
        ))}
      </ul>

      <h2>Display currency</h2>
      <p className="small muted">Every balance and amount also shows its value in this currency (market prices from CoinGecko).</p>
      <div className="seg">
        {(['usd', 'ngn'] as const).map((f) => (
          <button key={f} className={prefs.fiat === f ? 'on' : ''} onClick={() => props.onChange({ ...prefs, fiat: f })}>
            {f === 'usd' ? 'US Dollar ($)' : 'Naira (₦)'}
          </button>
        ))}
      </div>

      <h2>Network</h2>
      <div className="seg">
        {(['mainnet', 'testnet'] as const).map((m) => (
          <button
            key={m}
            className={prefs.mode === m ? 'on' : ''}
            onClick={() => {
              if (m === prefs.mode) return;
              if (m === 'mainnet' || confirm('Switch to TESTNET? Testnet coins have no value. Use it to practise sending.')) {
                props.onChange({ ...prefs, mode: m });
              }
            }}
          >
            {m === 'mainnet' ? 'Mainnet' : 'Testnet'}
          </button>
        ))}
      </div>

      <h2>Gram (TON) wallet version</h2>
      <p className="small muted">Each version is a different address from the same phrase. W5 is the newest. Pick the one that holds your Gram.</p>
      <div className="seg">
        {(['w5', 'v4'] as const).map((v) => (
          <button key={v} className={prefs.tonVersion === v ? 'on' : ''} onClick={() => props.onChange({ ...prefs, tonVersion: v })}>
            {v === 'w5' ? 'W5' : 'v4R2'}
          </button>
        ))}
      </div>

      <h2>Auto-lock after inactivity</h2>
      <p className="small muted">The wallet locks itself after this long with no taps or typing. Sending still asks for your password (or fingerprint on the phone).</p>
      <select
        aria-label="Auto-lock after inactivity"
        value={prefs.lockAfter}
        onChange={(e) => props.onChange({ ...prefs, lockAfter: Number(e.target.value) })}
      >
        {LOCK_AFTER_OPTIONS.map((m) => (
          <option key={m} value={m}>
            {lockAfterLabel(m)}
          </option>
        ))}
      </select>

      <Fingerprint />

      <h2>Security</h2>
      <button className="secondary" onClick={() => setPanel('reveal')}>
        Show recovery phrase
      </button>
      <button className="secondary" onClick={() => setPanel('password')}>
        Change password
      </button>
      <button className="secondary danger-text" onClick={() => setPanel('reset')}>
        Remove wallet from this device
      </button>
      <p className="small muted center">KASH MONI VAULT v{__APP_VERSION__} · auto-locks after {lockAfterLabel(prefs.lockAfter)} idle</p>
    </Screen>
  );
}

/**
 * Android only: turns fingerprint unlock + fingerprint sending on or off. The password is asked once,
 * to prove it is you and to hand the vault key to the Keystore; it is never stored by this screen.
 */
function Fingerprint() {
  const [info, setInfo] = useState<BiometricInfo | null>(null);
  const [ask, setAsk] = useState(false);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () =>
    fingerprintStatus().then((b) => {
      setInfo(b);
      if (!b.ready) setAsk(false);
    });
  useEffect(() => {
    refresh();
  }, []);
  // Not offered at all on the extension, the dev server, or phones without fingerprint hardware.
  if (!info || !info.available) return null;
  if (!info.enrolled) {
    return (
      <>
        <h2>Fingerprint</h2>
        <p className="small muted">Add a fingerprint in Android settings to unlock and confirm sends with it here.</p>
      </>
    );
  }
  const turnOn = async () => {
    if (!pw || busy) return;
    setBusy(true);
    setError(null);
    try {
      await enableFingerprint(pw);
      setPw('');
      await refresh();
    } catch (e: any) {
      if (e?.code !== 'CANCELED') setError(String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };
  const turnOff = async () => {
    setBusy(true);
    setError(null);
    await disableFingerprint();
    await refresh();
    setBusy(false);
  };
  return (
    <>
      <h2>Fingerprint</h2>
      {info.ready ? (
        <>
          <p className="small muted">
            Fingerprint is on: unlock and sending ask for your fingerprint instead of the password. Your recovery phrase and
            password change still need the password. Changing the password turns fingerprint off.
          </p>
          <button className="secondary" disabled={busy} onClick={turnOff}>
            Turn off fingerprint unlock
          </button>
        </>
      ) : !ask ? (
        <>
          <p className="small muted">
            Turn on to unlock and confirm sends with your fingerprint. The vault key is kept in this phone's protected
            Keystore and only released after a fingerprint match; the password keeps working as the fallback.
          </p>
          <button className="secondary" onClick={() => setAsk(true)}>
            Turn on fingerprint unlock
          </button>
        </>
      ) : (
        <>
          <PasswordField label="Password" value={pw} onChange={setPw} autoFocus onEnter={turnOn} />
          <ErrorBox error={error} />
          <div className="row">
            <button
              className="secondary"
              onClick={() => {
                setAsk(false);
                setPw('');
                setError(null);
              }}
            >
              Cancel
            </button>
            <button className="primary" disabled={busy || !pw} onClick={turnOn}>
              {busy ? 'Waiting for fingerprint...' : 'Continue'}
            </button>
          </div>
          <p className="small muted center">Then confirm with your fingerprint when Android asks.</p>
        </>
      )}
    </>
  );
}

function Reveal(props: { onBack: () => void }) {
  const [pw, setPw] = useState('');
  const [words, setWords] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Screen title="Recovery phrase" onBack={() => { setWords(null); props.onBack(); }}>
      <div className="warn">Anyone who sees these words can take your coins. Make sure no one is watching.</div>
      {words ? (
        <ol className="words">
          {words.map((w, i) => (
            <li key={i}>
              <span>{i + 1}</span>
              {w}
            </li>
          ))}
        </ol>
      ) : (
        <>
          <PasswordField label="Password" value={pw} onChange={setPw} autoFocus />
          <ErrorBox error={error} />
          <button
            className="primary"
            disabled={busy || !pw}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                setWords((await revealMnemonic(pw)).split(' '));
                setPw('');
              } catch (e: any) {
                setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Checking...' : 'Reveal'}
          </button>
        </>
      )}
    </Screen>
  );
}

function ChangePassword(props: { onBack: () => void }) {
  const [oldPw, setOld] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <Screen title="Change password" onBack={props.onBack}>
      {done ? (
        <div className="ok">Password changed.</div>
      ) : (
        <>
          <PasswordField label="Current password" value={oldPw} onChange={setOld} autoFocus />
          <PasswordField label="New password (12+ characters)" value={pw} onChange={setPw} />
          <PasswordField label="Repeat new password" value={pw2} onChange={setPw2} />
          <ErrorBox error={error} />
          <button
            className="primary"
            disabled={busy}
            onClick={async () => {
              const weak = checkPasswordStrength(pw);
              if (weak) return setError(weak);
              if (pw !== pw2) return setError('New passwords do not match.');
              setBusy(true);
              setError(null);
              try {
                await changePassword(oldPw, pw);
                setDone(true);
              } catch (e: any) {
                setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Re-encrypting...' : 'Change password'}
          </button>
        </>
      )}
    </Screen>
  );
}

function Reset(props: { onBack: () => void; onReset: () => void }) {
  const [text, setText] = useState('');
  return (
    <Screen title="Remove wallet" onBack={props.onBack}>
      <div className="warn danger">
        This deletes the encrypted wallet from this device. Your coins stay on the blockchain, but you can only get them back
        with your recovery phrase. Without it, they are lost forever.
      </div>
      <label className="field">
        <span>Type DELETE to confirm</span>
        <input value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
      </label>
      <button
        className="primary danger-btn"
        disabled={text !== 'DELETE'}
        onClick={async () => {
          await resetWallet();
          props.onReset();
        }}
      >
        Remove wallet
      </button>
    </Screen>
  );
}
