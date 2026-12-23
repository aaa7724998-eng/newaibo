package com.newaibo.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun remove(key: String)
}

interface AesGcmCipher {
    fun encrypt(plaintext: String): String?
    fun decrypt(payload: String): String?
}

/**
 * Encrypts user BYOK API keys using AndroidKeyStore AES-256-GCM before persisting them into
 * SharedPreferences. Automatically migrates legacy plaintext entries and exposes injectable
 * store/cipher interfaces for pure JVM unit testing.
 */
class AiboSecretStoreEngine(
    private val store: KeyValueStore,
    private val cipher: AesGcmCipher,
) {
    companion object {
        const val PREF_KEY_ENC = "apiKeyEncV1"
        const val PREF_KEY_LEGACY_PLAIN = "apiKey"
    }

    fun saveApiKey(apiKey: String): String {
        val trimmed = apiKey.trim()
        if (trimmed.isEmpty()) {
            clearApiKey()
            return "empty"
        }

        val encrypted = cipher.encrypt(trimmed)
        return if (encrypted != null) {
            store.putString(PREF_KEY_ENC, encrypted)
            store.remove(PREF_KEY_LEGACY_PLAIN)
            "keystore"
        } else {
            // Fallback only if Keystore is unavailable on an unusual OEM ROM.
            store.putString(PREF_KEY_LEGACY_PLAIN, trimmed)
            store.remove(PREF_KEY_ENC)
            "fallback"
        }
    }

    fun loadApiKey(): Pair<String, String> {
        val enc = store.getString(PREF_KEY_ENC)
        if (!enc.isNullOrBlank()) {
            val decrypted = cipher.decrypt(enc)
            if (!decrypted.isNullOrBlank()) {
                return Pair(decrypted.trim(), "keystore")
            }
        }

        val legacy = store.getString(PREF_KEY_LEGACY_PLAIN)?.trim() ?: ""
        if (legacy.isNotEmpty()) {
            val migrated = cipher.encrypt(legacy)
            if (migrated != null) {
                store.putString(PREF_KEY_ENC, migrated)
                store.remove(PREF_KEY_LEGACY_PLAIN)
                return Pair(legacy, "keystore")
            }
            return Pair(legacy, "fallback")
        }
        return Pair("", "empty")
    }

    fun clearApiKey() {
        store.remove(PREF_KEY_ENC)
        store.remove(PREF_KEY_LEGACY_PLAIN)
    }
}

object AiboSecretStore {
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "newaibo_api_key_aes_gcm_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128

    private class SharedPrefsStore(context: Context) : KeyValueStore {
        private val prefs = context.getSharedPreferences(AiboProactiveWorker.PREFS_NAME, Context.MODE_PRIVATE)
        override fun getString(key: String): String? = prefs.getString(key, null)
        override fun putString(key: String, value: String) {
            prefs.edit().putString(key, value).apply()
        }
        override fun remove(key: String) {
            prefs.edit().remove(key).apply()
        }
    }

    private val androidCipher = object : AesGcmCipher {
        override fun encrypt(plaintext: String): String? {
            return try {
                val key = getOrCreateKey() ?: return null
                val c = Cipher.getInstance(TRANSFORMATION)
                c.init(Cipher.ENCRYPT_MODE, key)
                val ivB64 = Base64.getEncoder().encodeToString(c.iv)
                val ctB64 = Base64.getEncoder().encodeToString(
                    c.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
                )
                "$ivB64:$ctB64"
            } catch (_: Exception) {
                null
            }
        }

        override fun decrypt(payload: String): String? {
            return try {
                val parts = payload.split(':')
                if (parts.size != 2) return null
                val iv = Base64.getDecoder().decode(parts[0])
                val ct = Base64.getDecoder().decode(parts[1])
                val key = getOrCreateKey() ?: return null
                val c = Cipher.getInstance(TRANSFORMATION)
                c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
                String(c.doFinal(ct), StandardCharsets.UTF_8)
            } catch (_: Exception) {
                null
            }
        }
    }

    private fun engine(context: Context): AiboSecretStoreEngine =
        AiboSecretStoreEngine(SharedPrefsStore(context), androidCipher)

    fun saveApiKey(context: Context, apiKey: String): String = engine(context).saveApiKey(apiKey)

    fun loadApiKey(context: Context): Pair<String, String> = engine(context).loadApiKey()

    fun clearApiKey(context: Context) = engine(context).clearApiKey()

    private fun getOrCreateKey(): SecretKey? {
        return try {
            val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
            val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
            if (existing != null) return existing

            val spec = KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()

            val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
            gen.init(spec)
            gen.generateKey()
        } catch (_: Exception) {
            null
        }
    }
}
