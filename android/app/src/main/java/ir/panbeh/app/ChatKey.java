package ir.panbeh.app;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Seals the page's key for its saved chats with one that lives in the Android Keystore and can't be read out of it.
 *  No user authentication on it: the background page saves chats with the phone locked. Base64 in and out, null on any
 *  failure (the page then starts its saved chats over). */
final class ChatKey {
    private static final String STORE = "AndroidKeyStore", ALIAS = "panbeh.chatcache", AES = "AES/GCM/NoPadding";
    private static final int IV = 12, RAW = 32;

    private ChatKey() {}

    private static synchronized SecretKey key(boolean create) throws Exception {
        KeyStore ks = KeyStore.getInstance(STORE);
        ks.load(null);
        SecretKey k = (SecretKey) ks.getKey(ALIAS, null);
        if (k != null || !create) return k;
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return g.generateKey();
    }

    static String wrap(String raw) {
        try {
            byte[] b = Base64.decode(raw, Base64.NO_WRAP);
            if (b.length != RAW) return null;
            Cipher c = Cipher.getInstance(AES);
            c.init(Cipher.ENCRYPT_MODE, key(true)); // the Keystore picks the IV
            byte[] iv = c.getIV(), sealed = c.doFinal(b), out = new byte[IV + sealed.length];
            if (iv.length != IV) return null;
            System.arraycopy(iv, 0, out, 0, IV);
            System.arraycopy(sealed, 0, out, IV, sealed.length);
            return Base64.encodeToString(out, Base64.NO_WRAP);
        } catch (Exception e) {
            Log.w("Panbeh", "chat key not sealed: " + e.getClass().getSimpleName());
            return null;
        }
    }

    static String unwrap(String data) {
        try {
            byte[] b = Base64.decode(data, Base64.NO_WRAP);
            SecretKey k = key(false);
            if (k == null || b.length <= IV) return null;
            Cipher c = Cipher.getInstance(AES);
            c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(128, b, 0, IV));
            return Base64.encodeToString(c.doFinal(b, IV, b.length - IV), Base64.NO_WRAP);
        } catch (Exception e) {
            Log.w("Panbeh", "chat key not opened: " + e.getClass().getSimpleName());
            return null;
        }
    }
}
