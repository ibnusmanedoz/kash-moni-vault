package com.kashmoni.vault;

// SECURITY-REVIEW: fingerprint gate for the vault. Holds a second copy of the (already Argon2-derived)
// vault key, encrypted with an AES-256-GCM Android Keystore key that is bound to biometric authentication:
// key generation sets setUserAuthenticationRequired(true) + AUTH_BIOMETRIC_STRONG with per-use auth, so the
// keystore refuses to encrypt or decrypt without a fresh fingerprint match through BiometricPrompt.
// A new fingerprint enrolled on the phone invalidates the key (setInvalidatedByBiometricEnrollment).
// The password keeps working as the fallback; the wrapped key is cleared whenever the vault is removed
// or the password changes.

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "BiometricVault")
public class BiometricVaultPlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "kmv_bio_vault_key_v1";
    private static final String PREFS = "kmv_secure_store";
    private static final String ENTRY = "bio_vault_v1";
    private static final int TAG_BITS = 128;
    private static final int AUTHENTICATORS = BiometricManager.Authenticators.BIOMETRIC_STRONG;

    private interface Authed {
        void use(Cipher cipher) throws Exception;
    }

    /** Builds a fresh, ready-to-use Cipher for one prompt attempt. */
    private interface CipherMaker {
        Cipher make() throws Exception;
    }

    /** True while a prompt is on screen: two overlapping BiometricPrompts cancel each other. */
    private volatile boolean prompting = false;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private boolean biometricReady() {
        try {
            return BiometricManager.from(getContext()).canAuthenticate(AUTHENTICATORS) == BiometricManager.BIOMETRIC_SUCCESS;
        } catch (Exception e) {
            return false;
        }
    }

    private SecretKey existingKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (!ks.containsAlias(ALIAS)) return null;
        return (SecretKey) ks.getKey(ALIAS, null);
    }

    private SecretKey createKey() throws Exception {
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(
                ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(true)
                .setInvalidatedByBiometricEnrollment(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Per-use biometric auth (timeout 0): every encrypt/decrypt needs a fresh fingerprint match.
            b.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        } else {
            // Same meaning on API 26-29: -1 = auth required for every use of the key.
            b.setUserAuthenticationValidityDurationSeconds(-1);
        }
        kg.init(b.build());
        return kg.generateKey();
    }

    /** Drops the wrapped vault key and the Keystore key. Never throws. */
    private void forget() {
        try {
            prefs().edit().remove(ENTRY).commit();
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS);
        } catch (Exception ignored) {
            // Nothing usable is left in prefs either way; the caller falls back to the password.
        }
    }

    private void prompt(final CipherMaker maker, final String subtitle, PluginCall call, final Authed onAuthed) {
        if (prompting) {
            // A second tap (or a second screen asking at once) while a prompt is already up would
            // cancel the first one; refuse this call and let the visible prompt finish.
            call.reject("Canceled", "CANCELED");
            return;
        }
        prompting = true;
        showPrompt(maker, subtitle, call, onAuthed, 0, new AtomicBoolean(false));
    }

    private void showPrompt(final CipherMaker maker, final String subtitle, final PluginCall call,
                            final Authed onAuthed, final int attempt, final AtomicBoolean done) {
        // BiometricPrompt is a fragment dialog: it has to be built and started on the main thread.
        // Capacitor delivers plugin calls on a background handler thread, so hop to the UI thread.
        getBridge().executeOnMainThread(() -> {
            try {
                Cipher cipher = maker.make();
                BiometricPrompt prompt = new BiometricPrompt(
                        getActivity(),
                        ContextCompat.getMainExecutor(getContext()),
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                                if (done.getAndSet(true)) return;
                                prompting = false;
                                try {
                                    BiometricPrompt.CryptoObject co = result.getCryptoObject();
                                    Cipher authed = co == null ? null : co.getCipher();
                                    if (authed == null) {
                                        call.reject("Fingerprint authentication failed", "BIOMETRIC_ERROR");
                                        return;
                                    }
                                    onAuthed.use(authed);
                                } catch (Exception e) {
                                    call.reject("Fingerprint authentication failed", "BIOMETRIC_ERROR");
                                }
                            }

                            @Override
                            public void onAuthenticationError(int code, CharSequence message) {
                                if (done.get()) return;
                                if (code == BiometricPrompt.ERROR_CANCELED && attempt < 2) {
                                    // Canceled by the system, not by the user: normal while the app is
                                    // still coming back to the screen (resuming from the background).
                                    // Ask again quietly after a moment so one tap is enough.
                                    new Handler(Looper.getMainLooper()).postDelayed(
                                            () -> showPrompt(maker, subtitle, call, onAuthed, attempt + 1, done), 450);
                                    return;
                                }
                                done.set(true);
                                prompting = false;
                                if (code == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                                        || code == BiometricPrompt.ERROR_USER_CANCELED
                                        || code == BiometricPrompt.ERROR_CANCELED) {
                                    call.reject("Canceled", "CANCELED");
                                } else if (code == BiometricPrompt.ERROR_NO_BIOMETRICS) {
                                    // Fingerprints were removed from the phone: the wrapped key is useless now.
                                    forget();
                                    call.reject("No fingerprint is set up on this phone", "NOT_ENROLLED");
                                } else {
                                    call.reject("Fingerprint authentication failed", "BIOMETRIC_ERROR");
                                }
                            }
                        });
                BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                        .setTitle("KASH MONI VAULT")
                        .setSubtitle(subtitle)
                        .setNegativeButtonText("Use password")
                        .setAllowedAuthenticators(AUTHENTICATORS)
                        .setConfirmationRequired(false)
                        .build();
                prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
            } catch (Exception e) {
                if (!done.getAndSet(true)) {
                    prompting = false;
                    call.reject("Could not start the fingerprint prompt", "BIOMETRIC_ERROR");
                }
            }
        });
    }

    @PluginMethod
    public void status(PluginCall call) {
        boolean available = false;
        boolean enrolled = false;
        boolean ready = false;
        try {
            int r = BiometricManager.from(getContext()).canAuthenticate(AUTHENTICATORS);
            enrolled = r == BiometricManager.BIOMETRIC_SUCCESS;
            available = enrolled || r == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED;
            ready = enrolled && prefs().getString(ENTRY, null) != null;
        } catch (Exception e) {
            // Report "not available" rather than failing the screen.
        }
        JSObject ret = new JSObject();
        ret.put("available", available);
        ret.put("enrolled", enrolled);
        ret.put("ready", ready);
        call.resolve(ret);
    }

    /** Wraps the vault key (base64 string) with a fresh biometric prompt. */
    @PluginMethod
    public void enroll(PluginCall call) {
        final String data = call.getString("data");
        if (data == null || data.isEmpty()) {
            call.reject("Missing data");
            return;
        }
        if (!biometricReady()) {
            call.reject("No fingerprint is set up on this phone", "NOT_ENROLLED");
            return;
        }
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            // A key left over from an earlier enrollment may be bound to a fingerprint that is gone.
            if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS);
            final SecretKey key = createKey();
            final Context ctx = getContext();
            prompt(() -> {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, key);
                return c;
            }, "Confirm it is you to turn on fingerprint", call, new Authed() {
                @Override
                public void use(Cipher authed) throws Exception {
                    byte[] iv = authed.getIV();
                    byte[] ct = authed.doFinal(data.getBytes(StandardCharsets.UTF_8));
                    String packed = Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
                    if (!ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(ENTRY, packed).commit()) {
                        call.reject("Could not save the fingerprint key");
                        return;
                    }
                    call.resolve();
                }
            });
        } catch (Exception e) {
            call.reject("Could not set up fingerprint unlock");
        }
    }

    /** Prompts, then returns { data: <the wrapped vault key> }. */
    @PluginMethod
    public void retrieve(PluginCall call) {
        String packed = prefs().getString(ENTRY, null);
        if (packed == null) {
            call.reject("Fingerprint unlock is not set up", "NOT_ENROLLED");
            return;
        }
        try {
            String[] parts = packed.split(":");
            if (parts.length != 2) throw new IllegalStateException("bad format");
            byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
            final byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
            SecretKey key = existingKey();
            if (key == null) {
                forget();
                call.reject("Fingerprint unlock is out of date", "KEY_INVALID");
                return;
            }
            final SecretKey decKey = key;
            try {
                // Probe once now so a key invalidated by a new fingerprint is reported straight away.
                Cipher probe = Cipher.getInstance("AES/GCM/NoPadding");
                probe.init(Cipher.DECRYPT_MODE, decKey, new GCMParameterSpec(TAG_BITS, iv));
            } catch (Exception e) {
                // KeyPermanentlyInvalidatedException: a fingerprint was added or removed after enrollment.
                forget();
                call.reject("Fingerprint unlock is out of date", "KEY_INVALID");
                return;
            }
            prompt(() -> {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, decKey, new GCMParameterSpec(TAG_BITS, iv));
                return c;
            }, "Confirm it is you to unlock", call, new Authed() {
                @Override
                public void use(Cipher authed) throws Exception {
                    byte[] plain = authed.doFinal(ct);
                    JSObject ret = new JSObject();
                    ret.put("data", new String(plain, StandardCharsets.UTF_8));
                    call.resolve(ret);
                }
            });
        } catch (Exception e) {
            call.reject("Could not read the fingerprint key");
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        forget();
        call.resolve();
    }
}
