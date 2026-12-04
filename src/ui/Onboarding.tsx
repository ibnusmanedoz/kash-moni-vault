import { useMemo, useState } from 'react';
import { isValidMnemonic, newMnemonic, normalizeMnemonic } from '../core/keys';
import { checkPasswordStrength } from '../core/vault';
import { createWallet } from '../core/wallet';
import type { AddressBook } from '../platform';
import { ErrorBox, Logo, PasswordField, Screen } from './components';

type Step = 'welcome' | 'show' | 'verify' | 'import' | 'password' | 'working';

function pickPositions(n: number): number[] {
  const set = new Set<number>();
  const r = new Uint32Array(8);
  while (set.size < 3) {
    crypto.getRandomValues(r);
    for (const x of r) if (set.size < 3) set.add(x % n);
  }
  return [...set].sort((a, b) => a - b);
}

export function Onboarding(props: { onDone: (a: AddressBook, backedUp: boolean) => void }) {
  const [step, setStep] = useState<Step>('welcome');
  const [mnemonic, setMnemonic] = useState('');
  const [isImport, setIsImport] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const words = useMemo(() => mnemonic.split(' '), [mnemonic]);

  if (step === 'welcome') {
    return (
      <Screen>
        <div className="hero">
          <Logo size={88} />
          <h1 className="brand">KASH MONI VAULT</h1>
          <p className="muted">Your keys. Your coins. BTC, ETH, BNB, USDT, Gram and Kaspa in one personal vault.</p>
        </div>
        <button
          className="primary"
          onClick={() => {
            setMnemonic(newMnemonic(24));
            setIsImport(false);
            setStep('show');
          }}
        >
          Create a new wallet
        </button>
        <button
          className="secondary"
          onClick={() => {
            setIsImport(true);
            setMnemonic('');
            setStep('import');
          }}
        >
          I already have a recovery phrase
        </button>
        <p className="small muted center">Nothing leaves this device. There is no account and no server.</p>
      </Screen>
    );
  }

  if (step === 'show') return <ShowPhrase words={words} onBack={() => setStep('welcome')} onNext={() => setStep('verify')} />;

  if (step === 'verify')
    return <VerifyPhrase words={words} onBack={() => setStep('show')} onNext={() => setStep('password')} />;

  if (step === 'import') {
    return (
      <Screen title="Import wallet" onBack={() => setStep('welcome')}>
        <p className="muted">Enter your 12 or 24 word BIP39 recovery phrase, words separated by spaces.</p>
        <textarea
          className="phrase-input"
          rows={5}
          value={mnemonic}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => setMnemonic(e.target.value)}
        />
        <p className="small muted">
          Tonkeeper phrases use a different, TON-only format and will not give the same Gram address here.
        </p>
        <ErrorBox error={error} />
        <button
          className="primary"
          onClick={() => {
            const m = normalizeMnemonic(mnemonic);
            const n = m.split(' ').length;
            if (n !== 12 && n !== 24) return setError(`Expected 12 or 24 words, got ${n}.`);
            if (!isValidMnemonic(m)) return setError('This phrase is not valid (a word is misspelled or the checksum fails).');
            setError(null);
            setMnemonic(m);
            setStep('password');
          }}
        >
          Continue
        </button>
      </Screen>
    );
  }

  if (step === 'password' || step === 'working') {
    return (
      <SetPassword
        working={step === 'working'}
        onBack={() => setStep(isImport ? 'import' : 'verify')}
        onSubmit={async (pw) => {
          setStep('working');
          try {
            const addresses = await createWallet(mnemonic, pw);
            setMnemonic('');
            props.onDone(addresses, true);
          } catch (e: any) {
            setStep('password');
            throw e;
          }
        }}
      />
    );
  }
  return null;
}

function ShowPhrase(props: { words: string[]; onBack: () => void; onNext: () => void }) {
  const [ack, setAck] = useState(false);
  const [revealed, setRevealed] = useState(false);
  return (
    <Screen title="Recovery phrase" onBack={props.onBack}>
      <div className="warn">
        Write these {props.words.length} words on paper, in order, and keep them offline. Anyone with them can take your coins.
        Never type them into a website or share a screenshot.
      </div>
      {revealed ? (
        <ol className="words">
          {props.words.map((w, i) => (
            <li key={i}>
              <span>{i + 1}</span>
              {w}
            </li>
          ))}
        </ol>
      ) : (
        <button className="secondary" onClick={() => setRevealed(true)}>
          Tap to reveal (make sure no one is watching)
        </button>
      )}
      <label className="check">
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I wrote it down on paper
      </label>
      <button className="primary" disabled={!ack || !revealed} onClick={props.onNext}>
        Continue
      </button>
    </Screen>
  );
}

function VerifyPhrase(props: { words: string[]; onBack: () => void; onNext: () => void }) {
  const positions = useMemo(() => pickPositions(props.words.length), [props.words]);
  const [answers, setAnswers] = useState<string[]>(['', '', '']);
  const [error, setError] = useState<string | null>(null);
  return (
    <Screen title="Check your backup" onBack={props.onBack}>
      <p className="muted">Enter these words from your paper backup.</p>
      {positions.map((p, i) => (
        <label className="field" key={p}>
          <span>Word #{p + 1}</span>
          <input
            value={answers[i]}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))}
          />
        </label>
      ))}
      <ErrorBox error={error} />
      <button
        className="primary"
        onClick={() => {
          const ok = positions.every((p, i) => answers[i].trim().toLowerCase() === props.words[p]);
          if (!ok) return setError('One or more words do not match. Check your paper backup.');
          props.onNext();
        }}
      >
        Verify
      </button>
    </Screen>
  );
}

function SetPassword(props: { working: boolean; onBack: () => void; onSubmit: (pw: string) => Promise<void> }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const weak = checkPasswordStrength(pw);
    if (weak) return setError(weak);
    if (pw !== pw2) return setError('Passwords do not match.');
    setError(null);
    try {
      await props.onSubmit(pw);
    } catch (e: any) {
      setError(e?.message ?? 'Could not create wallet');
    }
  };
  return (
    <Screen title="Set a password" onBack={props.working ? undefined : props.onBack}>
      <p className="muted">
        This password encrypts your recovery phrase on this device. It is needed to unlock and to sign every transaction. It
        cannot be recovered; your paper phrase can always restore the wallet.
      </p>
      <PasswordField label="Password (12+ characters)" value={pw} onChange={setPw} autoFocus />
      <PasswordField label="Repeat password" value={pw2} onChange={setPw2} onEnter={submit} />
      <ErrorBox error={error} />
      <button className="primary" disabled={props.working} onClick={submit}>
        {props.working ? 'Encrypting... (a few seconds)' : 'Create vault'}
      </button>
    </Screen>
  );
}
