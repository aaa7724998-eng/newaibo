package com.newaibo.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AiboPhase2Test {

    @Test
    fun calendarProjectionIsStrictlyZeroTitle() {
        assertEquals(3, AiboCalendarHelper.PROJECTION.size)
        val joined = AiboCalendarHelper.PROJECTION.joinToString(",") { it.lowercase() }
        assertEquals("begin,end,availability", joined)
        assertFalse(joined.contains("title"))
        assertFalse(joined.contains("description"))
        assertFalse(joined.contains("location"))
        assertFalse(joined.contains("organizer"))
    }

    @Test
    fun calendarBusyEvaluatorRespectsAvailabilityAndLookahead() {
        val now = 1_700_000_000_000L
        val slots = listOf(
            // Free event right now -> ignored
            CalendarSlot(now - 600_000L, now + 600_000L, availability = 1),
            // Busy event active right now
            CalendarSlot(now - 300_000L, now + 15 * 60_000L, availability = AiboCalendarHelper.AVAILABILITY_BUSY),
            // Busy event starting in 20 minutes
            CalendarSlot(now + 20 * 60_000L, now + 50 * 60_000L, availability = AiboCalendarHelper.AVAILABILITY_BUSY),
            // Distant busy event > 30 minutes away -> ignored for lookahead
            CalendarSlot(now + 60 * 60_000L, now + 90 * 60_000L, availability = AiboCalendarHelper.AVAILABILITY_BUSY),
        )
        val res = AiboCalendarHelper.evaluateBusySlots(slots, now)
        assertTrue(res.available)
        assertTrue(res.busyNow)
        assertEquals(now + 15 * 60_000L, res.busyUntilMs)
        assertTrue(res.busyWithin30m)
        assertEquals(20, res.nextBusyInMin)

        // When only free/distant events remain -> not busy
        val clear = AiboCalendarHelper.evaluateBusySlots(listOf(slots[0], slots[3]), now)
        assertFalse(clear.busyNow)
        assertFalse(clear.busyWithin30m)
        assertNull(clear.nextBusyInMin)
    }

    @Test
    fun weatherParserAndCacheEnforcePrivacyPermissionAndTtl() {
        val now = 1_700_000_000_000L
        val sampleJson = """
            {
              "latitude": 25.03,
              "longitude": 121.56,
              "current": { "temperature_2m": 22.4, "precipitation": 0.0, "weather_code": 2 },
              "hourly": {
                "temperature_2m": [22.0, 21.0, 19.5, 17.0, 16.8, 16.5],
                "precipitation_probability": [10, 20, 45, 70, 80, 60]
              }
            }
        """.trimIndent()

        val parsed = AiboLocationWeatherHelper.parseOpenMeteoJson(sampleJson, now)
        assertTrue(parsed.available)
        assertEquals(22.4, parsed.temperatureC ?: 0.0, 0.01)
        assertEquals(-5.9, parsed.tempDelta6hC ?: 0.0, 0.01)
        assertFalse(parsed.isRaining)
        assertTrue(parsed.rainSoon)
        assertEquals("cloudy", parsed.condition)
        val serialized = parsed.toJson().toString()
        assertFalse(serialized.contains("25.03"))
        assertFalse(serialized.contains("121.56"))
        assertFalse(serialized.contains("latitude"))
        assertFalse(serialized.contains("longitude"))

        // Permission denied never invokes fetcher
        var fetchCalls = 0
        val denied = AiboLocationWeatherHelper.fetchWithCache(false, now, false, parsed) {
            fetchCalls += 1
            parsed
        }
        assertFalse(denied.available)
        assertEquals("permission-denied", denied.status)
        assertEquals(0, fetchCalls)

        // Within 60m TTL -> cached hit
        val cachedHit = AiboLocationWeatherHelper.fetchWithCache(
            true,
            now + 30 * 60_000L,
            false,
            parsed,
        ) {
            fetchCalls += 1
            parsed
        }
        assertTrue(cachedHit.available)
        assertTrue(cachedHit.fromCache)
        assertEquals("cached", cachedHit.status)
        assertEquals(0, fetchCalls)

        // Past 60m TTL -> refetches
        val refetched = AiboLocationWeatherHelper.fetchWithCache(
            true,
            now + 61 * 60_000L,
            false,
            parsed,
        ) {
            fetchCalls += 1
            parsed.copy(temperatureC = 17.0, fetchedAtMs = now + 61 * 60_000L)
        }
        assertTrue(refetched.available)
        assertFalse(refetched.fromCache)
        assertEquals(1, fetchCalls)

        // Offline/null fetch -> unavailable
        val offline = AiboLocationWeatherHelper.fetchWithCache(true, now + 61 * 60_000L, true, parsed) { null }
        assertFalse(offline.available)
        assertEquals("unavailable", offline.status)
    }

    @Test
    fun healthAggregatorProducesMinimalScalarSummary() {
        val base = 1_700_000_000_000L
        val summary = AiboHealthAggregator.summarize(
            sleeps = listOf(
                SleepInput(base - 30 * 3_600_000L, base - 23 * 3_600_000L),
                SleepInput(base - 6 * 3_600_000L, base - 30 * 60_000L), // latest: 330 min
            ),
            stepCounts = listOf(1200L, 0L, -5L, 4800L, 4100L),
        )
        assertTrue(summary.available)
        assertEquals(330L, summary.sleepDurationMin)
        assertEquals(base - 30 * 60_000L, summary.wakeTimeMs)
        assertEquals(10100L, summary.todaySteps)
    }

    @Test
    fun calendarBusyBlocksBackgroundGateUnlessTest() {
        val now = 10_000_000L
        val base = BgGateInput(
            enabled = true,
            hasApiKey = true,
            dndActive = false,
            quietEnabled = true,
            quietStartHour = 23,
            quietEndHour = 8,
            currentHour = 14,
            unansweredStreak = 0,
            maxUnansweredStreak = 1,
            nowMs = now,
            nextAllowedAtMs = 0L,
            lastActivityAtMs = now - 60 * 60_000L,
            idleThresholdMs = 45 * 60_000L,
            slot = "day",
            isTest = false,
            calendarBusy = true,
        )
        val blocked = AiboProactiveRules.evaluateBackgroundGate(base)
        assertFalse(blocked.allowed)
        assertEquals("calendar-busy", blocked.skipReason)

        assertTrue(AiboProactiveRules.evaluateBackgroundGate(base.copy(isTest = true)).allowed)
    }
}
