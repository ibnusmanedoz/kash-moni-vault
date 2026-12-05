import { useState } from 'react';
import { coinsFor } from '../core/networks';
import type { Prefs } from '../core/prefs';
import { changePassword, revealMnemonic, resetWallet } from '../core/wallet';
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
      <p className="small muted center">KASH MONI VAULT v{__APP_VERSION__} · auto-locks after 5 minutes idle</p>
    </Screen>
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
