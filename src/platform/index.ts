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
  onShouldLock() {
    /* popup closes on blur; session expiry handles locking */
  },
  onBack() {},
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
let devSession: SessionData | null = null;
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
    if (devSession && devSession.until < Date.now()) devSession = null;
    return devSession;
  },
  async saveSession(s) {
    devSession = s;
  },
  async clearSession() {
    devSession = null;
  },
  onShouldLock() {},
  onBack() {},
};

export const platform: Platform =
  __PLATFORM__ === 'extension' ? extension : __PLATFORM__ === 'android' ? android : webDev;

export const SESSION_MINUTES = 5;
