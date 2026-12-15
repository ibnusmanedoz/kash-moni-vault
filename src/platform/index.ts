// SECURITY-REVIEW: where the encrypted vault and the unlocked-session data live on each platform.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';


/** Public addresses derived at unlock. Kept only in memory-backed session storage, never localStorage. */
export type AddressBook = Record<string, string>;

export interface SessionData {
  until: number; // epoch ms
  /** Book version that made these addresses (BOOK_VERSION in core/wallet). Older ones are dropped. */
  v?: number;
  addresses: AddressBook;
}

export interface BiometricInfo {
  /** The phone has fingerprint/face hardware (enrolled or not). */
  available: boolean;
  /** A fingerprint is enrolled on the phone. */
  enrolled: boolean;
  /** A wrapped vault key is stored and can be released after a fingerprint prompt. */
  ready: boolean;
}

export interface BiometricGate {
  status(): Promise<BiometricInfo>;
  /** data: base64 vault key. Prompts for a fingerprint, then stores it wrapped by the Keystore key. */
  enroll(data: string): Promise<void>;
  /** Prompts for a fingerprint and returns { data: base64 vault key }. */
  retrieve(): Promise<{ data?: string }>;
  clear(): Promise<void>;
}

export interface Platform {
  name: 'extension' | 'android' | 'web-dev';
  loadVault(): Promise<string | null>;
  saveVault(json: string): Promise<void>;
  clearVault(): Promise<void>;
  loadSession(): Promise<SessionData | null>;
  saveSession(s: SessionData): Promise<void>;
  clearSession(): Promise<void>;
  /** Fingerprint gate (Android only): the Keystore holds the vault key behind a biometric prompt. */
  biometric?: BiometricGate;
  /** Called when the app goes to background for long enough that it should lock. */
  onShouldLock(cb: () => void): void;
  onBack(cb: () => void): void;
  /** Extension only: true when the wallet is running as a normal browser tab, not the toolbar popup. */
  isTab?(): Promise<boolean>;
  /** Extension only: open the wallet in a full browser tab so it stays open when the popup would close. */
  openInTab?(): Promise<void>;
}

// ---------- Chrome extension ----------
const extension: Platform = {
  name: 'extension',
  async loadVault() {
    const r = await chrome.storage.local.get('vault');
    return (r.vault as string) ?? null;
  },
  async saveVault(json) {
    await chrome.storage.local.set({ vault: json });
  },
  async clearVault() {
    await chrome.storage.local.remove('vault');
  },
  async loadSession() {
    // storage.session is memory-only and cleared when the browser closes.
    const r = await chrome.storage.session.get('session');
    const s = r.session as SessionData | undefined;
    if (!s || s.until < Date.now()) {
      await chrome.storage.session.remove('session');
      return null;
    }
    return s;
  },
  async saveSession(s) {
    await chrome.storage.session.set({ session: s });
  },
  async clearSession() {
    await chrome.storage.session.remove('session');
  },
  onShouldLock(cb) {
    /* The popup closes on blur; session expiry handles locking. The popup and a wallet tab share
       storage.session, so when one of them locks (the session key is removed) the other locks too. */
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' && 'session' in changes && changes.session.newValue === undefined) cb();
    });
  },
  onBack() {},
  async isTab() {
    // getCurrent() is the wallet's own tab, or nothing when running in the toolbar popup.
    return !!(await chrome.tabs.getCurrent());
  },
  async openInTab() {
    if (await chrome.tabs.getCurrent()) return;
    const url = chrome.runtime.getURL('index.html');
    await chrome.tabs.create({ url });
    window.close(); // the popup's job is done
  },
};

// ---------- Android (Capacitor) ----------
interface KeystoreVaultPlugin {
  save(o: { data: string }): Promise<void>;
  load(): Promise<{ exists: boolean; data?: string }>;
  clear(): Promise<void>;
}
const KeystoreVault = registerPlugin<KeystoreVaultPlugin>('KeystoreVault');

interface BiometricVaultPlugin {
  status(): Promise<BiometricInfo>;
  enroll(o: { data: string }): Promise<void>;
  retrieve(): Promise<{ data?: string }>;
  clear(): Promise<void>;
}
const BiometricVault = registerPlugin<BiometricVaultPlugin>('BiometricVault');
let memSession: SessionData | null = null;

function requireNative() {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('Android bridge unavailable. Update "Android System WebView" and "Chrome" from the Play Store, then reopen the app.');
  }
}

const android: Platform = {
  name: 'android',
  async loadVault() {
    requireNative();
    const r = await KeystoreVault.load();
    return r.exists ? (r.data ?? null) : null;
  },
  async saveVault(json) {
    await KeystoreVault.save({ data: json });
  },
  async clearVault() {
    await KeystoreVault.clear();
    // Removing the vault must also remove the fingerprint-wrapped copy of its key.
    try {
      await BiometricVault.clear();
    } catch {
      /* ignore: nothing stored */
    }
  },
  async loadSession() {
    if (memSession && memSession.until < Date.now()) memSession = null;
    return memSession;
  },
  async saveSession(s) {
    memSession = s;
  },
  async clearSession() {
    memSession = null;
  },
  biometric: {
    status: async () => {
      requireNative();
      return BiometricVault.status();
    },
    enroll: async (data) => {
      requireNative();
      await BiometricVault.enroll({ data });
    },
    retrieve: async () => {
      requireNative();
      return BiometricVault.retrieve();
    },
    clear: async () => {
      requireNative();
      await BiometricVault.clear();
    },
  },
  onShouldLock(cb) {
    let pausedAt = 0;
    App.addListener('pause', () => {
      pausedAt = Date.now();
    });
    App.addListener('resume', () => {
      if (pausedAt && Date.now() - pausedAt > 2 * 60 * 1000) cb();
    });
  },
  onBack(cb) {
    App.addListener('backButton', () => cb());
  },
};

// ---------- Browser dev server only (npm run dev). Not shipped in builds. ----------
// Held in sessionStorage so a page reload keeps the unlocked session; it is public addresses only,
// lives per tab, and still expires at `until`.
const DEV_SESSION_KEY = 'kmv.dev.session';
function readDevSession(): SessionData | null {
  try {
    const raw = sessionStorage.getItem(DEV_SESSION_KEY);
    return raw ? (JSON.parse(raw) as SessionData) : null;
  } catch {
    return null;
  }
}
let devSession: SessionData | null = readDevSession();
const webDev: Platform = {
  name: 'web-dev',
  async loadVault() {
    return localStorage.getItem('kmv.dev.vault');
  },
  async saveVault(json) {
    localStorage.setItem('kmv.dev.vault', json);
  },
  async clearVault() {
    localStorage.removeItem('kmv.dev.vault');
  },
  async loadSession() {
    if (!devSession) devSession = readDevSession();
    if (devSession && devSession.until < Date.now()) await webDev.clearSession();
    return devSession;
  },
  async saveSession(s) {
    devSession = s;
    try {
      sessionStorage.setItem(DEV_SESSION_KEY, JSON.stringify(s));
    } catch {
      /* ignore: storage full or disabled */
    }
  },
  async clearSession() {
    devSession = null;
    try {
      sessionStorage.removeItem(DEV_SESSION_KEY);
    } catch {
      /* ignore */
    }
  },
  onShouldLock() {},
  onBack() {},
};

export const platform: Platform =
  __PLATFORM__ === 'extension' ? extension : __PLATFORM__ === 'android' ? android : webDev;

// Default idle auto-lock, also the lifetime of an unlocked session. The user can pick a longer
// (or shorter) one in Settings; this is what applies until they do (and the value prefs falls back to).
// Browser dev server only: KMV_SESSION_MINUTES overrides it for long local testing.
export const SESSION_MINUTES = __PLATFORM__ === 'web-dev' ? __DEV_SESSION_MINUTES__ : 30;
