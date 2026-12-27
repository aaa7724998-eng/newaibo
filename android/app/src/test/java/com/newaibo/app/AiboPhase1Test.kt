package com.newaibo.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

class AiboPhase1Test {

    private class MemoryStore : KeyValueStore {
        val data = mutableMapOf<String, String>()
        override fun getString(key: String): String? = data[key]
        override fun putString(key: String, value: String) { data[key] = value }
        override fun remove(key: String) { data.remove(key) }
    }

    private class JvmAesGcmCipher(private val fail: Boolean = false) : AesGcmCipher {
        private val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        override fun encrypt(plaintext: String): String? {
            if (fail) return null
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.ENCRYPT_MODE, key)
            val iv = Base64.getEncoder().encodeToString(c.iv)
            val ct = Base64.getEncoder().encodeToString(c.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8)))
            return "$iv:$ct"
        }

        override fun decrypt(payload: String): String? {
            if (fail) return null
            return try {
                val parts = payload.split(':')
                if (parts.size != 2) return null
                val iv = Base64.getDecoder().decode(parts[0])
                val ct = Base64.getDecoder().decode(parts[1])
                val c = Cipher.getInstance("AES/GCM/NoPadding")
                c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
                String(c.doFinal(ct), StandardCharsets.UTF_8)
            } catch (_: Exception) {
                null
            }
        }
    }

    @Test
    fun secretStoreEncryptsMigratesFallbackAndClearsCleanly() {
        val store = MemoryStore()
        val engine = AiboSecretStoreEngine(store, JvmAesGcmCipher())

        // Encrypt & round-trip
        val mode = engine.saveApiKey("  sample-secret-value  ")
        assertEquals("keystore", mode)
        assertNull(store.getString(AiboSecretStoreEngine.PREF_KEY_LEGACY_PLAIN))
        val storedEnc = store.getString(AiboSecretStoreEngine.PREF_KEY_ENC)
        assertNotEquals("sample-secret-value", storedEnc)
        assertEquals(Pair("sample-secret-value", "keystore"), engine.loadApiKey())

        // Legacy plaintext auto-migration
        val legacyStore = MemoryStore().apply {
            putString(AiboSecretStoreEngine.PREF_KEY_LEGACY_PLAIN, "legacy-key-123")
        }
        val legacyEngine = AiboSecretStoreEngine(legacyStore, JvmAesGcmCipher())
        assertEquals(Pair("legacy-key-123", "keystore"), legacyEngine.loadApiKey())
        assertNull(legacyStore.getString(AiboSecretStoreEngine.PREF_KEY_LEGACY_PLAIN))
        assertTrue(!legacyStore.getString(AiboSecretStoreEngine.PREF_KEY_ENC).isNullOrBlank())

        // Corrupt ciphertext fails safely to empty
        val corruptStore = MemoryStore().apply {
            putString(AiboSecretStoreEngine.PREF_KEY_ENC, "bad:payload")
        }
        val corruptEngine = AiboSecretStoreEngine(corruptStore, JvmAesGcmCipher())
        assertEquals(Pair("", "empty"), corruptEngine.loadApiKey())

        // Blank save clears all entries
        assertEquals("empty", engine.saveApiKey("   "))
        assertNull(store.getString(AiboSecretStoreEngine.PREF_KEY_ENC))

        // Unavailable keystore falls back gracefully
        val fbStore = MemoryStore()
        val fbEngine = AiboSecretStoreEngine(fbStore, JvmAesGcmCipher(fail = true))
        assertEquals("fallback", fbEngine.saveApiKey("rom-fallback-key"))
        assertEquals(Pair("rom-fallback-key", "fallback"), fbEngine.loadApiKey())
    }

    @Test
    fun quietHoursAndStaleSlotGuardsWorkAcrossBoundaries() {
        assertTrue(AiboProactiveRules.isWithinQuietHours(23, true, 23, 8))
        assertTrue(AiboProactiveRules.isWithinQuietHours(3, true, 23, 8))
        assertFalse(AiboProactiveRules.isWithinQuietHours(8, true, 23, 8))
        assertFalse(AiboProactiveRules.isWithinQuietHours(14, true, 23, 8))
        assertFalse(AiboProactiveRules.isWithinQuietHours(2, false, 23, 8))
        assertTrue(AiboProactiveRules.isWithinQuietHours(13, true, 12, 15))
        assertFalse(AiboProactiveRules.isWithinQuietHours(16, true, 12, 15))

        assertFalse(AiboProactiveRules.isStaleSlot("morning", 8, false))
        assertTrue(AiboProactiveRules.isStaleSlot("morning", 15, false))
        // Every hour outside quiet hours must be reachable.
        for (hour in 8..22) {
            assertFalse("hour $hour", AiboProactiveRules.isStaleSlot(AiboProactiveRules.detectSlot(hour), hour, false))
        }
        assertFalse(AiboProactiveRules.isStaleSlot("night", 22, false))
        assertTrue(AiboProactiveRules.isStaleSlot("night", 10, false))
        assertFalse(AiboProactiveRules.isStaleSlot("morning", 15, true))
    }

    @Test
    fun backgroundGateEnforcesPriorityAndTestOverrides() {
        val base = BgGateInput(
            enabled = true,
            hasApiKey = true,
            quietEnabled = true,
            quietStartHour = 23,
            quietEndHour = 8,
            currentHour = 14,
            unansweredStreak = 0,
            maxUnansweredStreak = 1,
            nowMs = 10_000_000L,
            nextAllowedAtMs = 0L,
            lastActivityAtMs = 10_000_000L - 60 * 60_000L,
            idleThresholdMs = 45 * 60_000L,
            slot = "day",
            isTest = false,
        )

        assertTrue(AiboProactiveRules.evaluateBackgroundGate(base).allowed)
        assertEquals("disabled", AiboProactiveRules.evaluateBackgroundGate(base.copy(enabled = false)).skipReason)
        assertEquals("no-api-key", AiboProactiveRules.evaluateBackgroundGate(base.copy(hasApiKey = false)).skipReason)
        assertEquals("quiet-hours", AiboProactiveRules.evaluateBackgroundGate(base.copy(currentHour = 23)).skipReason)
        assertEquals("unanswered-streak", AiboProactiveRules.evaluateBackgroundGate(base.copy(unansweredStreak = 1)).skipReason)
        assertEquals("cooldown", AiboProactiveRules.evaluateBackgroundGate(base.copy(nextAllowedAtMs = base.nowMs + 1000)).skipReason)
        assertEquals("not-idle-yet", AiboProactiveRules.evaluateBackgroundGate(base.copy(lastActivityAtMs = base.nowMs - 5000)).skipReason)
        assertEquals("stale-slot", AiboProactiveRules.evaluateBackgroundGate(base.copy(slot = "morning")).skipReason)

        // Test trigger bypasses timing/DND/streak guards when API key exists
        assertTrue(AiboProactiveRules.evaluateBackgroundGate(base.copy(unansweredStreak = 3, isTest = true)).allowed)
        assertEquals("no-api-key", AiboProactiveRules.evaluateBackgroundGate(base.copy(hasApiKey = false, isTest = true)).skipReason)
    }

    @Test
    fun textCleanupAndBackgroundMessagesRespectFirewallAndBudget() {
        assertTrue(AiboProactiveRules.isSilentToken("  [[SILENT]] "))
        assertFalse(AiboProactiveRules.isSilentToken("晚安"))

        val cleaned = AiboProactiveRules.cleanProactiveText("「[OS]mood=happy[/OS] 你吃飽了沒|||剛想到你」")
        assertFalse(cleaned.contains("[OS]"))
        assertFalse(cleaned.contains("|||"))
        assertEquals("你吃飽了沒 剛想到你", cleaned)

        val msgs = AiboProactiveRules.buildBackgroundMessages(
            notebook = "喜歡無糖綠茶，晚上常追劇。",
            recentTurnsJson = """[{"role":"user","content":"今天開會好累"},{"role":"assistant","content":"辛苦了耶"}]""",
            curiosityHint = "想起你之前說喜歡無糖茶",
            hour = 20,
            allowSilence = true,
        )
        assertEquals(4, msgs.length())
        val systemPrompt = msgs.getJSONObject(0).getString("content")
        assertTrue(systemPrompt.length <= AiboProactiveRules.MAX_SYSTEM_PROMPT_CHARS)
        val banned = listOf("不要說", "別說", "禁止說", "不可說", "絕對不能", "切勿", "切記不要", "千萬別")
        for (phrase in banned) {
            assertFalse("Unexpected banned phrase: $phrase", systemPrompt.contains(phrase))
        }
    }
}
