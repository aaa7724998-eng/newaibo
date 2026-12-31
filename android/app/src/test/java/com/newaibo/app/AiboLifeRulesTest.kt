package com.newaibo.app

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AiboLifeRulesTest {
    private fun gate(birthday: Boolean, quiet: Boolean = false) = AiboProactiveRules.evaluateBackgroundGate(
        BgGateInput(
            enabled = true, hasApiKey = true, quietEnabled = quiet,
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
        assertEquals(3 * 3_600_000L, AiboProactiveRules.cooldownAfterSendMs(1))
        assertEquals(20 * 3_600_000L, AiboProactiveRules.cooldownAfterSendMs(9))
        assertEquals(5_400_000L, AiboProactiveRules.cooldownAfterSendMs(1, "[0,5400000,7200000]"))
        assertEquals(7_200_000L, AiboProactiveRules.cooldownAfterSendMs(4, "[0,5400000,7200000]"))
        assertEquals(1_800_000L, AiboProactiveRules.cooldownAfterSendMs(1, "[0]"))
    }

    @Test
    fun dayNoteFollowsTheClockAndTheDate() {
        val notes = "{\"2026-03-02\":{\"today\":\"今天對方放假。\",\"hers\":[[8,\"早餐草莓吐司\"],[13,\"下午拼拼圖\"]]}}"
        assertEquals("今天對方放假。\n你自己正在過的一天：早餐草莓吐司。", AiboProactiveRules.dayNote(notes, "2026-03-02", 10))
        assertTrue(AiboProactiveRules.dayNote(notes, "2026-03-02", 22).contains("拼圖"))
        assertEquals("今天對方放假。", AiboProactiveRules.dayNote(notes, "2026-03-02", 7))
        assertEquals("", AiboProactiveRules.dayNote(notes, "2026-03-03", 10))
        assertEquals("", AiboProactiveRules.dayNote("壞掉", "2026-03-02", 10))
    }

    @Test
    fun knowsTheHourAndWhenThingsWereSaid() {
        val at = java.util.GregorianCalendar(2026, 2, 2, 14, 40).timeInMillis
        val messages = AiboProactiveRules.buildBackgroundMessages(
            notebook = "", recentTurnsJson = "[{\"role\":\"user\",\"content\":\"六點要練球\",\"at\":$at},{\"role\":\"assistant\",\"content\":\"加油\",\"at\":$at}]",
            careText = "", hour = 22, dateLabel = "3/2 ", clock = "22:45",
        )
        assertTrue(messages.getJSONObject(0).getString("content").contains("現在是3/2 晚上 22:45。"))
        assertEquals("（3/2 14:40）六點要練球", messages.getJSONObject(1).getString("content"))
        assertEquals("加油", messages.getJSONObject(2).getString("content"))
        assertTrue(messages.getJSONObject(3).getString("content").contains("現在是3/2 22:45"))
    }

    @Test
    fun aNotificationIsOnlyWhatSheSays() {
        assertEquals("欸，在忙嗎？ 記得喝水。", AiboProactiveRules.cleanProactiveText("（拿著杯子晃過來） 欸，在忙嗎？ （戳戳）記得喝水。"))
        assertEquals("3/5（週四）見。", AiboProactiveRules.cleanProactiveText("3/5（週四）見。"))
        assertEquals("（戳戳）", AiboProactiveRules.cleanProactiveText("（戳戳）"))
    }

    @Test
    fun endsLongMessagesAfterAWholeSentence() {
        val text = AiboProactiveRules.cleanProactiveText("妳在忙嗎？" + "記得喝水喔。".repeat(30))
        assertTrue(text.length <= AiboProactiveRules.MAX_MESSAGE_CHARS)
        assertTrue(text.startsWith("你在忙嗎？") && text.endsWith("。"))
    }

    @Test
    fun usesTheSamePersonaAndKeepsInstructionsWithinTheCap() {
        val messages: JSONArray = AiboProactiveRules.buildBackgroundMessages(
            notebook = "筆".repeat(450), recentTurnsJson = "[]", careText = "念".repeat(120), hour = 20,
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

    private fun afterQuiet(hours: Long, hasCare: Boolean) = AiboProactiveRules.evaluateBackgroundGate(
        BgGateInput(
            enabled = true, hasApiKey = true, quietEnabled = false, quietStartHour = 0, quietEndHour = 0,
            currentHour = 14, unansweredStreak = 0, maxUnansweredStreak = 3, nowMs = hours * 3_600_000L,
            nextAllowedAtMs = 0L, lastActivityAtMs = 0L, idleThresholdMs = 4 * 3_600_000L, slot = "day", hasCare = hasCare,
        )
    )

    @Test
    fun writesSoonerWhenSomethingIsOnHerMind() {
        assertEquals("not-idle-yet", afterQuiet(0, hasCare = true).skipReason)
        assertTrue(afterQuiet(1, hasCare = true).allowed)
        assertEquals("nothing-on-mind", afterQuiet(1, hasCare = false).skipReason)
        assertTrue(afterQuiet(5, hasCare = false).allowed)
    }

    @Test
    fun picksTheMatterWhoseTimeHasComeAndCrossesItOff() {
        val json = """[{"id":"a","text":"舊的","dueAt":10,"expiresAt":100},
            {"id":"b","text":"期末考順不順利","dueAt":50,"expiresAt":200},
            {"id":"c","text":"還早","dueAt":500,"expiresAt":900}]"""
        assertEquals("b", AiboProactiveRules.pickDueCare(json, 60)?.id)
        val left = AiboProactiveRules.withoutCare(json, "b")
        assertEquals("a", AiboProactiveRules.pickDueCare(left, 60)?.id)
        assertEquals(null, AiboProactiveRules.pickDueCare(left, 150))
        assertEquals(null, AiboProactiveRules.pickDueCare("壞掉", 60))
    }
}
