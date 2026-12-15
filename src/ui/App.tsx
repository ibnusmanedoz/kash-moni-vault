import { useCallback, useEffect, useRef, useState } from 'react';
import { coinsFor } from '../core/networks';
import { clearPrefs, loadPrefs, savePrefs, type Prefs } from '../core/prefs';
import {
  addressBatch,
  BOOK_VERSION,
  MAX_RECEIVE_INDEX,
  extendSession,
  fingerprintStatus,
  lock as lockWallet,
  moreReceiveAddresses,
  moreReceiveAddressesWithFingerprint,
  unlock,
  unlockWithFingerprint,
} from '../core/wallet';
import { platform, type AddressBook, type BiometricInfo } from '../platform';
import { ErrorBox, Logo, PasswordField, Screen } from './components';
import { Onboarding } from './Onboarding';
import { Send } from './Send';
import { Settings } from './Settings';
import { CoinView, Home, addressFor, sourcesFor, useBalances } from './Wallet';
import { PricesProvider, usePrices } from './fiat';

type Phase = 'loading' | 'onboarding' | 'locked' | 'unlocked';
type Route = { name: 'home' } | { name: 'coin'; id: string } | { name: 'send'; id: string } | { name: 'settings' };

export function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [addresses, setAddresses] = useState<AddressBook>({});
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [fatal, setFatal] = useState<string | null>(null);
  const [inTab, setInTab] = useState(false); // extension: running as a full tab, so "open in tab" is done
  const lastActive = useRef(Date.now());

  const setPrefs = useCallback((p: Prefs) => {
    savePrefs(p);
    setPrefsState(p);
  }, []);

  const doLock = useCallback(async () => {
    await lockWallet();
    setAddresses({});
    setRoute({ name: 'home' });
    setPhase((p) => (p === 'unlocked' ? 'locked' : p));
  }, []);

  useEffect(() => {
    (async () => {
      const vault = await platform.loadVault();
      if (!vault) return setPhase('onboarding');
      const s = await platform.loadSession();
      if (s && s.v === BOOK_VERSION) {
        setAddresses(s.addresses);
        setPhase('unlocked');
      } else {
        // Session left over from an older version (other book version): unlock again.
        if (s) await platform.clearSession();
        setPhase('locked');
      }
    })().catch((e) => setFatal(String(e?.message ?? e)));
    platform.isTab?.().then(setInTab, () => {});
    platform.onShouldLock(() => void doLock());
    platform.onBack(() => setRoute((r) => (r.name === 'home' ? r : { name: 'home' })));
  }, [doLock]);

  // Idle auto-lock (the duration picked in Settings) and session extension on activity.
  useEffect(() => {
    if (phase !== 'unlocked') return;
    // A new auto-lock duration applies to the session that is already unlocked, without waiting for activity.
    void extendSession(addresses);
    let lastExtend = Date.now();
    const onActivity = () => {
      lastActive.current = Date.now();
      if (Date.now() - lastExtend > 30_000) {
        lastExtend = Date.now();
        void extendSession(addresses);
      }
    };
    const timer = setInterval(() => {
      if (Date.now() - lastActive.current > prefs.lockAfter * 60_000) void doLock();
    }, 10_000);
    window.addEventListener('pointerdown', onActivity);
    window.addEventListener('keydown', onActivity);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
    };
  }, [phase, addresses, doLock, prefs.lockAfter]);

  if (fatal)
    return (
      <Screen>
        <div className="hero">
          <Logo size={72} />
          <h1 className="brand">KASH MONI VAULT</h1>
        </div>
        <ErrorBox error={`Could not open the vault storage: ${fatal}`} />
      </Screen>
    );

  if (phase === 'loading') return <div className="screen center-all"><Logo /></div>;

  if (phase === 'onboarding')
    return (
      <Onboarding
        onDone={(a, backedUp) => {
          setAddresses(a);
          setPrefs({ ...prefs, backedUp });
          lastActive.current = Date.now();
          setPhase('unlocked');
        }}
      />
    );

  if (phase === 'locked')
    return (
      <Unlock
        receiveIndex={prefs.receiveIndex}
        tonLegacy={prefs.tonLegacy}
        onUnlocked={(a) => {
          setAddresses(a);
          lastActive.current = Date.now();
          setPhase('unlocked');
        }}
        onReset={() => {
          clearPrefs();
          setPrefsState(loadPrefs());
          setPhase('onboarding');
        }}
      />
    );

  return (
    <PricesProvider fiat={prefs.fiat} mode={prefs.mode} setFiat={(f) => setPrefs({ ...prefs, fiat: f })}>
    <Unlocked
      prefs={prefs}
      setPrefs={setPrefs}
      addresses={addresses}
      setAddresses={setAddresses}
      route={route}
      setRoute={setRoute}
      onLock={doLock}
      onOpenTab={platform.openInTab && !inTab ? () => void platform.openInTab!() : undefined}
      onReset={() => {
        clearPrefs();
        setPrefsState(loadPrefs());
        setAddresses({});
        setPhase('onboarding');
      }}
    />
    </PricesProvider>
  );
}

function Unlocked(props: {
  prefs: Prefs;
  setPrefs: (p: Prefs) => void;
  addresses: AddressBook;
  setAddresses: (a: AddressBook) => void;
  route: Route;
  setRoute: (r: Route) => void;
  onLock: () => void;
  onOpenTab?: () => void;
  onReset: () => void;
}) {
  const { prefs, addresses, route, setRoute } = props;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const onDiscovered = useCallback(
    (key: string, index: number) => {
      const p = prefsRef.current;
      if ((p.receiveIndex[key] ?? 0) < index) props.setPrefs({ ...p, receiveIndex: { ...p.receiveIndex, [key]: index } });
    },
    [props.setPrefs],
  );
  const { balances, refresh: refreshBalances } = useBalances(prefs, addresses, onDiscovered);
  const prices = usePrices();
  const refresh = useCallback(() => {
    refreshBalances();
    prices.refresh();
  }, [refreshBalances, prices.refresh]);
  const coin = route.name === 'coin' || route.name === 'send' ? coinsFor(prefs.mode).find((c) => c.id === route.id) : undefined;

  if (route.name === 'settings')
    return <Settings prefs={prefs} onChange={props.setPrefs} onBack={() => setRoute({ name: 'home' })} onReset={props.onReset} />;

  if (route.name === 'coin' && coin)
    return (
      <CoinView
        coin={coin}
        prefs={prefs}
        addresses={addresses}
        balance={balances[coin.id]}
        onBack={() => setRoute({ name: 'home' })}
        onSend={() => setRoute({ name: 'send', id: coin.id })}
        onNewAddress={() => {
          const key = `${prefs.mode}:${coin.chain}`;
          const next = Math.min((prefs.receiveIndex[key] ?? 0) + 1, MAX_RECEIVE_INDEX);
          props.setPrefs({ ...prefs, receiveIndex: { ...prefs.receiveIndex, [key]: next } });
        }}
        onMoreAddresses={async (password: string | null) => {
          const key = `${prefs.mode}:${coin.chain}`;
          const batch = addressBatch(coin.chain);
          const from = Math.min((prefs.receiveIndex[key] ?? 0) + 1, MAX_RECEIVE_INDEX - batch);
          // Derives fresh addresses from the seed (password, or null = fingerprint prompt), keeps them in the session,
          // then shows the first new one.
          const book = password
            ? await moreReceiveAddresses(password, prefs.mode, coin.chain, from, batch, addresses)
            : await moreReceiveAddressesWithFingerprint(prefs.mode, coin.chain, from, batch, addresses);
          props.setAddresses(book);
          props.setPrefs({ ...prefs, receiveIndex: { ...prefs.receiveIndex, [key]: from } });
          refreshBalances();
        }}
      />
    );

  if (route.name === 'send' && coin)
    return (
      <Send
        coin={coin}
        prefs={prefs}
        from={addressFor(coin, prefs, addresses)}
        sources={sourcesFor(coin, prefs, addresses)}
        balance={balances[coin.id]?.value ?? null}
        onBack={() => {
          refresh();
          setRoute({ name: 'coin', id: coin.id });
        }}
        onSent={(chain, to) => {
          const list = prefs.known[chain] ?? [];
          if (!list.includes(to)) props.setPrefs({ ...prefs, known: { ...prefs.known, [chain]: [...list, to].slice(-200) } });
        }}
      />
    );

  return (
    <Home
      prefs={prefs}
      addresses={addresses}
      balances={balances}
      onRefresh={refresh}
      onOpen={(id) => setRoute({ name: 'coin', id })}
      onSettings={() => setRoute({ name: 'settings' })}
      onLock={props.onLock}
      onOpenTab={props.onOpenTab}
    />
  );
}

function Unlock(props: {
  receiveIndex: Record<string, number>;
  tonLegacy: number;
  onUnlocked: (a: AddressBook) => void;
  onReset: () => void;
}) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [bio, setBio] = useState<BiometricInfo | null>(null);
  useEffect(() => {
    let live = true;
    fingerprintStatus().then((b) => live && setBio(b));
    return () => {
      live = false;
    };
  }, []);
  // The password field takes focus only once we know fingerprint is not set up. Autofocusing at
  // mount popped the keyboard up over the fingerprint button, and the first tap went to closing it.
  useEffect(() => {
    if (bio && !bio.ready) document.querySelector<HTMLInputElement>('.pw input')?.focus();
  }, [bio]);
  const submitFingerprint = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const a = await unlockWithFingerprint(props.receiveIndex, props.tonLegacy);
      setPw('');
      props.onUnlocked(a);
    } catch (e: any) {
      if (e?.code !== 'CANCELED') setError(e.message);
      // The wrapped key may be gone now (fingerprint changed, vault re-keyed): refresh the button state.
      fingerprintStatus().then(setBio);
    } finally {
      setBusy(false);
    }
  };
  const submit = async () => {
    if (!pw || busy) return;
    setBusy(true);
    setError(null);
    try {
      const a = await unlock(pw, props.receiveIndex, props.tonLegacy);
      setPw('');
      props.onUnlocked(a);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen>
      <div className="hero">
        <Logo size={72} />
        <h1 className="brand">KASH MONI VAULT</h1>
      </div>
      <PasswordField
        label="Password"
        value={pw}
        onChange={setPw}
        onEnter={submit}
      />
      <ErrorBox error={error} />
      <button className="primary" disabled={busy || !pw} onClick={submit}>
        {busy ? 'Unlocking...' : 'Unlock'}
      </button>
      {bio?.ready && (
        <button className="secondary" disabled={busy} onClick={submitFingerprint}>
          Unlock with fingerprint
        </button>
      )}
      {!confirmReset ? (
        <button className="link center" onClick={() => setConfirmReset(true)}>
          Forgot password?
        </button>
      ) : (
        <div className="warn">
          The password cannot be recovered. You can remove this wallet and restore it with your recovery phrase.
          <button
            className="secondary danger-text"
            onClick={async () => {
              if (confirm('Remove the wallet from this device? You will need your recovery phrase to restore it.')) {
                await platform.clearSession();
                await platform.clearVault();
                props.onReset();
              }
            }}
          >
            Remove and restore from phrase
          </button>
        </div>
      )}
    </Screen>
  );
}
