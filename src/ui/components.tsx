import { useEffect, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';

export function Screen(props: { title?: string; onBack?: () => void; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="screen">
      {(props.title || props.onBack) && (
        <header className="bar">
          {props.onBack ? (
            <button className="icon" onClick={props.onBack} aria-label="Back">
              ←
            </button>
          ) : (
            <span className="icon-space" />
          )}
          <h1>{props.title}</h1>
          <div className="bar-right">{props.right}</div>
        </header>
      )}
      <main className="content">{props.children}</main>
    </div>
  );
}

export function Logo({ size = 56 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect x="4" y="4" width="56" height="56" rx="14" fill="#123b2c" stroke="#f2b632" strokeWidth="3" />
      <circle cx="32" cy="32" r="14" fill="none" stroke="#f2b632" strokeWidth="3" />
      <circle cx="32" cy="32" r="4" fill="#f2b632" />
      <path d="M32 18v6M32 40v6M18 32h6M40 32h6" stroke="#f2b632" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Qr({ value }: { value?: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (!value) return setSrc('');
    QRCode.toDataURL(value, { margin: 1, width: 220, errorCorrectionLevel: 'M' }).then(setSrc).catch(() => setSrc(''));
  }, [value]);
  return src ? <img className="qr" src={src} alt="Address QR code" width={220} height={220} /> : <div className="qr" />;
}

/** Extension popup: new tab. Android: plain navigation, which Capacitor hands to the system browser. */
export function ExternalLink(props: { href: string; children: ReactNode }) {
  const android = __PLATFORM__ === 'android';
  return (
    <a className="button secondary" href={props.href} target={android ? undefined : '_blank'} rel="noreferrer noopener">
      {props.children}
    </a>
  );
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error" role="alert">{error}</div> : null;
}

/** Highlights the first and last 6 characters so they are easy to compare. */
export function AddressText({ address }: { address?: string }) {
  if (!address) return null;
  if (address.length <= 14) return <code className="addr">{address}</code>;
  return (
    <code className="addr">
      <b>{address.slice(0, 6)}</b>
      {address.slice(6, -6)}
      <b>{address.slice(-6)}</b>
    </code>
  );
}

let clearTimer: ReturnType<typeof setTimeout> | undefined;

/** Copies text and clears the clipboard after 60 seconds (when the app still has focus). */
export async function copyWithAutoClear(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
  if (clearTimer) clearTimeout(clearTimer);
  clearTimer = setTimeout(async () => {
    try {
      // Reading the clipboard would trigger a permission prompt, so we clear it while the app has focus.
      if (document.hasFocus()) await navigator.clipboard.writeText('');
    } catch {
      /* ignore */
    }
  }, 60_000);
}

export function PasswordField(props: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean; onEnter?: () => void }) {
  const [show, setShow] = useState(false);
  return (
    <label className="field">
      <span>{props.label}</span>
      <div className="pw">
        <input
          type={show ? 'text' : 'password'}
          value={props.value}
          autoFocus={props.autoFocus}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => props.onChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && props.onEnter?.()}
        />
        <button type="button" className="link" onClick={() => setShow(!show)}>
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
    </label>
  );
}
