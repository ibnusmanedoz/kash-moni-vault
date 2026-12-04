package com.kashmoni.vault;

// SECURITY-REVIEW: wraps the (already password-encrypted) vault with an AES-256-GCM key held in the
// Android Keystore. The Keystore key is non-exportable and bound to this device, so a copied vault file
// is useless without this phone, and the password is still needed on top.

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.security.keystore.StrongBoxUnavailableException;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "KeystoreVault")
public class KeystoreVaultPlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "kmv_vault_wrap_key_v1";
    private static final String PREFS = "kmv_secure_store";
    private static final String ENTRY = "vault_v1";
    private static final int TAG_BITS = 128;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(ALIAS)) {
            return (SecretKey) ks.getKey(ALIAS, null);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                return generateKey(true);
            } catch (StrongBoxUnavailableException e) {
                // Fall through to the regular hardware-backed keystore.
            }
        }
        return generateKey(false);
    }

    private SecretKey generateKey(boolean strongBox) throws Exception {
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(
                ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true);
        if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            b.setIsStrongBoxBacked(true);
        }
        kg.init(b.build());
        return kg.generateKey();
    }

    @PluginMethod
    public void save(PluginCall call) {
        String data = call.getString("data");
        if (data == null || data.isEmpty()) {
            call.reject("Missing data");
            return;
        }
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
            byte[] iv = c.getIV();
            byte[] ct = c.doFinal(data.getBytes(StandardCharsets.UTF_8));
            String packed = Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
            boolean ok = prefs().edit().putString(ENTRY, packed).commit();
            if (!ok) {
                call.reject("Could not write vault");
                return;
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Keystore encryption failed");
        }
    }

    @PluginMethod
    public void load(PluginCall call) {
        String packed = prefs().getString(ENTRY, null);
        JSObject ret = new JSObject();
        if (packed == null) {
            ret.put("exists", false);
            call.resolve(ret);
            return;
        }
        try {
            String[] parts = packed.split(":");
            if (parts.length != 2) throw new IllegalStateException("bad format");
            byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
            byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(TAG_BITS, iv));
            byte[] plain = c.doFinal(ct);
            ret.put("exists", true);
            ret.put("data", new String(plain, StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Keystore decryption failed");
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        try {
            prefs().edit().remove(ENTRY).commit();
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not clear vault");
        }
    }
}
