package com.newaibo.app

import org.json.JSONArray
import org.json.JSONObject

data class BgGateInput(
    val enabled: Boolean,
    val hasApiKey: Boolean,
    val quietEnabled: Boolean,
    val quietStartHour: Int,
    val quietEndHour: Int,
    val currentHour: Int,
    val unansweredStreak: Int,
    val maxUnansweredStreak: Int,
    val nowMs: Long,
    val nextAllowedAtMs: Long,
    val lastActivityAtMs: Long,
    val idleThresholdMs: Long,
    val slot: String,
    val isTest: Boolean = false,
    val calendarBusy: Boolean = false,
    val birthdayGreetingDue: Boolean = false,
    val hasCare: Boolean = false,
)

/** Something she wants to bring up, synced from src/life/cares.ts. */
data class BgCare(val id: String, val text: String)

data class BgGateDecision(
    val allowed: Boolean,
    val skipReason: String? = null,
)

/**
 * Pure Kotlin background proactive rules (100% JVM unit-testable, zero Android SDK coupling).
 * Mirrors newaibo's natural Taiwanese casual companion invariants and zero negative rules.
 */
object AiboProactiveRules {
    const val SILENT_TOKEN = "[[SILENT]]"
    const val MAX_SYSTEM_PROMPT_CHARS = 1200
    const val MAX_MESSAGE_CHARS = 120
    /** Shortest pause before she writes about something that is actually on her mind. */
    const val REASON_IDLE_MS = 45 * 60_000L
    /** After choosing silence she lets it rest instead of reconsidering every half hour. */
    const val SILENT_REST_MS = 3_600_000L

    private val osBlockRegex = Regex("\\[OS][\\s\\S]*?\\[/OS]", RegexOption.IGNORE_CASE)
    private val osTagRegex = Regex("\\[/?OS]", RegexOption.IGNORE_CASE)

    private val stageRegex = Regex("(?<=^|[。！？!?～~…）\\s])[（(][^（）()]{2,80}[）)]\\s*")

    fun normalizeHour(hour: Int): Int = ((hour % 24) + 24) % 24

    fun isWithinQuietHours(hour: Int, enabled: Boolean, startHour: Int, endHour: Int): Boolean {
        if (!enabled) return false
        val start = normalizeHour(startHour)
        val end = normalizeHour(endHour)
        if (start == end) return false
        val h = normalizeHour(hour)
        return if (start < end) h in start until end else h >= start || h < end
    }

    fun isStaleSlot(slot: String, hour: Int, isTest: Boolean): Boolean {
        if (isTest) return false
        val h = normalizeHour(hour)
        val allowed = when (slot) {
            "morning" -> h in 7..11
            "night" -> h in 21..23
            else -> h in 8..22
        }
        return !allowed
    }

    fun detectSlot(hour: Int): String {
        val h = normalizeHour(hour)
        return when {
            h in 5..11 -> "morning"
            h >= 21 || h < 4 -> "night"
            else -> "day"
        }
    }

    fun evaluateBackgroundGate(input: BgGateInput): BgGateDecision {
        if (!input.isTest) {
            if (!input.enabled) return BgGateDecision(false, "disabled")
            if (!input.hasApiKey) return BgGateDecision(false, "no-api-key")
            if (input.calendarBusy) return BgGateDecision(false, "calendar-busy")
            if (isWithinQuietHours(input.currentHour, input.quietEnabled, input.quietStartHour, input.quietEndHour)) {
                return BgGateDecision(false, "quiet-hours")
            }
            if (!input.birthdayGreetingDue && input.unansweredStreak >= input.maxUnansweredStreak) {
                return BgGateDecision(false, "unanswered-streak")
            }
            if (!input.birthdayGreetingDue && input.nowMs < input.nextAllowedAtMs) {
                return BgGateDecision(false, "cooldown")
            }
            val idleMs = (input.nowMs - input.lastActivityAtMs).coerceAtLeast(0L)
            if (idleMs < minOf(REASON_IDLE_MS, input.idleThresholdMs)) {
                return BgGateDecision(false, "not-idle-yet")
            }
            if (!input.hasCare && !input.birthdayGreetingDue && idleMs < input.idleThresholdMs) {
                return BgGateDecision(false, "nothing-on-mind")
            }
            if (isStaleSlot(input.slot, input.currentHour, false)) {
                return BgGateDecision(false, "stale-slot")
            }
            return BgGateDecision(true, null)
        }

        // Test trigger bypasses timing/streak/idle/stale guards while respecting missing API key.
        return if (input.hasApiKey) BgGateDecision(true, null) else BgGateDecision(false, "no-api-key")
    }

    /** The most recent matter whose time has come and has not passed. */
    fun pickDueCare(caresJson: String, nowMs: Long): BgCare? {
        val cares = try { JSONArray(caresJson) } catch (_: Exception) { return null }
        return (0 until cares.length())
            .mapNotNull { cares.optJSONObject(it) }
            .filter { it.optString("text").isNotBlank() && nowMs in it.optLong("dueAt") until it.optLong("expiresAt") }
            .maxByOrNull { it.optLong("dueAt") }
            ?.let { BgCare(it.optString("id"), it.optString("text")) }
    }

    fun withoutCare(caresJson: String, id: String): String {
        val cares = try { JSONArray(caresJson) } catch (_: Exception) { return "[]" }
        val left = JSONArray()
        for (i in 0 until cares.length()) {
            val care = cares.optJSONObject(i) ?: continue
            if (care.optString("id") != id) left.put(care)
        }
        return left.toString()
    }

    /** The waits of the chosen pace (src/proactive/gate.ts); without them, the "often" ones. */
    fun cooldownAfterSendMs(streakAfterSend: Int, waitsJson: String = ""): Long {
        val synced = try { JSONArray(waitsJson) } catch (_: Exception) { JSONArray() }
        val waits = (0 until synced.length()).map { synced.optLong(it) }
            .ifEmpty { listOf(0L, 3 * 3_600_000L, 6 * 3_600_000L, 20 * 3_600_000L) }
        return waits[streakAfterSend.coerceIn(0, waits.size - 1)].coerceAtLeast(30 * 60_000L)
    }

    /** Whether the owner works today, and what she herself is doing at this hour. */
    fun dayNote(dayNotesJson: String, date: String, hour: Int): String {
        val day = try { JSONObject(dayNotesJson).optJSONObject(date) } catch (_: Exception) { null } ?: return ""
        val hers = day.optJSONArray("hers") ?: JSONArray()
        val now = (0 until hers.length()).mapNotNull { hers.optJSONArray(it) }.lastOrNull { it.optInt(0) <= hour }
        val doing = now?.optString(1).orEmpty()
        return listOf(day.optString("today"), if (doing.isBlank()) "" else "你自己正在過的一天：$doing。")
            .filter { it.isNotBlank() }.joinToString("\n")
    }

    /** "5/20" matches May 20th; blank or malformed text never matches. */
    fun isBirthday(birthday: String, month: Int, day: Int): Boolean {
        val parts = birthday.trim().split("/").mapNotNull { it.toIntOrNull() }
        return parts.size == 2 && parts[0] == month && parts[1] == day
    }

    fun describeGap(ms: Long): String {
        val hours = ms / 3_600_000.0
        return when {
            hours < 6 -> ""
            hours < 24 -> "約 ${Math.round(hours)} 小時"
            else -> "約 ${Math.round(hours / 24)} 天"
        }
    }

    fun isSilentToken(raw: String): Boolean = raw.trim().contains(SILENT_TOKEN)

    fun clockOf(ms: Long): String = java.text.SimpleDateFormat("H:mm", java.util.Locale.ROOT).format(java.util.Date(ms))

    fun dayAndClockOf(ms: Long): String = java.text.SimpleDateFormat("M/d H:mm", java.util.Locale.ROOT).format(java.util.Date(ms))

    /** A long message ends after a whole sentence, never halfway through one. */
    private fun wholeSentences(text: String): String {
        if (text.length <= MAX_MESSAGE_CHARS) return text
        val head = text.take(MAX_MESSAGE_CHARS)
        val end = head.indexOfLast { it in "。！？!?～…）" }
        return if (end > 20) head.take(end + 1) else head
    }

    fun cleanProactiveText(raw: String): String {
        return raw
            .replace(osBlockRegex, "")
            .replace(osTagRegex, "")
            .replace("|||", " ")
            .replace(Regex("\\s+"), " ")
            .trim()
            .trim('"', '「', '」', '“', '”')
            .replace("妳", "你")
            // A notification is only what she says; acting belongs to the app.
            .let { text -> text.replace(stageRegex, "").trim().ifEmpty { text } }
            .trim()
            .let(::wholeSentences)
    }

    fun buildBackgroundMessages(
        notebook: String,
        recentTurnsJson: String,
        careText: String,
        hour: Int,
        allowSilence: Boolean = true,
        persona: String = "",
        lifeContext: String = "",
        dayNote: String = "",
        dateLabel: String = "",
        clock: String = "",
        gapMs: Long = 0L,
        birthdayToday: Boolean = false,
    ): JSONArray {
        val period = when (normalizeHour(hour)) {
            in 5..10 -> "早上"
            in 11..13 -> "中午"
            in 14..17 -> "下午"
            in 18..22 -> "晚上"
            else -> "深夜"
        }

        val cleanNotebook = notebook.trim().take(450)
        val cleanCare = careText.trim().take(120)
        val silenceLine = if (allowSilence) {
            "如果現在覺得安靜陪著就好，可以直接只回覆 $SILENT_TOKEN。"
        } else {
            "請自然開個短短的新話題。"
        }

        val gap = describeGap(gapMs)
        val head = buildString {
            append(persona.trim().ifEmpty {
                "你是 Aibo，住在使用者手機裡的台灣熟人伴侶，講話像平常傳訊息給熟朋友一樣自然隨性、簡短有溫度，有自己的小想法和喜好。"
            })
            append("\n\n## 此刻\n現在是${dateLabel}${period}${if (clock.isBlank()) "" else " $clock"}。")
            if (gap.isNotEmpty()) append("距離上次說話${gap}。")
            if (birthdayToday) append("今天是對方的生日，你一直放在心上。")
            if (dayNote.isNotBlank()) append("\n${dayNote.take(160)}")
            if (lifeContext.isNotBlank()) append("\n${lifeContext.trim().take(260)}")
        }
        val tail = buildString {
            if (cleanCare.isNotEmpty()) {
                append("\n\n你心裡惦記著一件事（寫給自己的備忘，換成你此刻會說的話）：")
                append(cleanCare)
            }
            if (cleanCare.isEmpty() && dayNote.contains("你自己")) append("\n\n可以順口分享你自己正在做的事，或關心對方現在的狀況。")
            append("\n\n主動傳一則 10 到 32 字的台灣繁體中文口語短訊，直接輸出說出口的話。")
            append(if (birthdayToday) "這次由你先開口祝對方生日快樂。" else silenceLine)
        }
        // The notebook gives way first, so the instructions above and below always stay whole.
        val notebookHeader = "\n\n關於對方你記得的印象：\n"
        val room = MAX_SYSTEM_PROMPT_CHARS - head.length - tail.length - notebookHeader.length
        val middle = if (cleanNotebook.isNotEmpty() && room > 40) notebookHeader + cleanNotebook.take(room) else ""
        val systemPrompt = (head + middle + tail).take(MAX_SYSTEM_PROMPT_CHARS)

        val messages = JSONArray()
        messages.put(JSONObject().put("role", "system").put("content", systemPrompt))

        try {
            val arr = JSONArray(recentTurnsJson)
            val start = (arr.length() - 12).coerceAtLeast(0)
            for (i in start until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val role = obj.optString("role", "")
                val content = obj.optString("content", "").trim().take(240)
                if ((role == "user" || role == "assistant") && content.isNotEmpty()) {
                    val at = obj.optLong("at", 0L)
                    val said = if (role == "user" && at > 0L) "（${dayAndClockOf(at)}）$content" else content
                    messages.put(JSONObject().put("role", role).put("content", said))
                }
            }
        } catch (_: Exception) {
            // ignore malformed recent turns cache
        }

        messages.put(
            JSONObject()
                .put("role", "user")
                .put("content", "（${if (clock.isBlank()) "此刻" else "現在是$dateLabel$clock，"}手機安靜了一陣子，前面聊的事照這個時間來看。你想到對方，決定傳一句自然短訊，或選擇保持安靜。）")
        )
        return messages
    }
}
