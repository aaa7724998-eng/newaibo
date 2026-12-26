package com.newaibo.app

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AiboLifeRulesTest {
    private fun gate(birthday: Boolean, quiet: Boolean = false) = AiboProactiveRules.evaluateBackgroundGate(
        BgGateInput(
            enabled = true, hasApiKey = true, dndActive = false, quietEnabled = quiet,
            quietStartHour = 0, quietEndHour = 23, currentHour = 10, unansweredStreak = 3,
            maxUnansweredStreak = 3, nowMs = 100_000_000L, nextAllowedAtMs = 200_000_000L,
            lastActivityAtMs = 0L, idleThresholdMs = 60_000L, slot = "day", birthdayGreetingDue = birthday,
        )
    )

    @Test
    fun birthdayReachesOutEvenAfterSilenceButRespectsQuietHours() {
        assertEquals("unanswered-streak", gate(birthday = false).skipReason)
        assertTrue(gate(birthday = true).allowed)
        assertEquals("quiet-hours", gate(birthday = true, quiet = true).skipReason)
    }

    @Test
    fun matchesBirthdayOnlyOnTheDay() {
        assertTrue(AiboProactiveRules.isBirthday("5/20", 5, 20))
        assertFalse(AiboProactiveRules.isBirthday("5/20", 5, 21))
        assertFalse(AiboProactiveRules.isBirthday("", 5, 20))
    }

    @Test
    fun spacesOutUnansweredMessages() {
        assertEquals(20 * 3_600_000L, AiboProactiveRules.cooldownAfterSendMs(1))
        assertEquals(72 * 3_600_000L, AiboProactiveRules.cooldownAfterSendMs(2))
    }

    @Test
    fun usesTheSamePersonaAndKeepsInstructionsWithinTheCap() {
        val messages: JSONArray = AiboProactiveRules.buildBackgroundMessages(
            notebook = "筆".repeat(450), recentTurnsJson = "[]", curiosityHint = "念".repeat(120), hour = 20,
            persona = "同一個她".repeat(168), lifeContext = "約".repeat(150), dateLabel = "5/20 ",
            gapMs = 3 * 86_400_000L, birthdayToday = true,
        )
        val system = messages.getJSONObject(0).getString("content")
        assertTrue(system.length <= AiboProactiveRules.MAX_SYSTEM_PROMPT_CHARS)
        assertTrue(system.startsWith("同一個她"))
        assertTrue(system.contains("5/20 晚上"))
        assertTrue(system.contains("約 3 天"))
        assertTrue(system.endsWith("祝對方生日快樂。"))
    }
}
