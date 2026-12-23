package com.newaibo.app

import org.json.JSONArray
import org.json.JSONObject

data class BgGateInput(
    val enabled: Boolean,
    val hasApiKey: Boolean,
    val dndActive: Boolean,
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
)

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

    private val osBlockRegex = Regex("\\[OS][\\s\\S]*?\\[/OS]", RegexOption.IGNORE_CASE)
    private val osTagRegex = Regex("\\[/?OS]", RegexOption.IGNORE_CASE)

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
            "morning" -> h in 7..10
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
            if (input.dndActive) return BgGateDecision(false, "system-dnd")
            if (input.calendarBusy) return BgGateDecision(false, "calendar-busy")
            if (isWithinQuietHours(input.currentHour, input.quietEnabled, input.quietStartHour, input.quietEndHour)) {
                return BgGateDecision(false, "quiet-hours")
            }
            if (input.unansweredStreak >= input.maxUnansweredStreak) {
                return BgGateDecision(false, "unanswered-streak")
            }
            if (input.nowMs < input.nextAllowedAtMs) {
                return BgGateDecision(false, "cooldown")
            }
            val idleMs = (input.nowMs - input.lastActivityAtMs).coerceAtLeast(0L)
            if (idleMs < input.idleThresholdMs) {
                return BgGateDecision(false, "not-idle-yet")
            }
            if (isStaleSlot(input.slot, input.currentHour, false)) {
                return BgGateDecision(false, "stale-slot")
            }
            return BgGateDecision(true, null)
        }

        // Test trigger bypasses timing/streak/idle/stale guards while respecting missing API key.
        return if (input.hasApiKey) BgGateDecision(true, null) else BgGateDecision(false, "no-api-key")
    }

    fun isSilentToken(raw: String): Boolean = raw.trim().contains(SILENT_TOKEN)

    fun cleanProactiveText(raw: String): String {
        return raw
            .replace(osBlockRegex, "")
            .replace(osTagRegex, "")
            .replace("|||", " ")
            .replace(Regex("\\s+"), " ")
            .trim()
            .trim('"', '「', '」', '“', '”')
            .trim()
            .take(80)
    }

    fun buildBackgroundMessages(
        notebook: String,
        recentTurnsJson: String,
        curiosityHint: String,
        hour: Int,
        allowSilence: Boolean = true,
    ): JSONArray {
        val period = when (normalizeHour(hour)) {
            in 5..10 -> "早上"
            in 11..13 -> "中午"
            in 14..17 -> "下午"
            in 18..22 -> "晚上"
            else -> "深夜"
        }

        val cleanNotebook = notebook.trim().take(450)
        val cleanHint = curiosityHint.trim().take(120)
        val silenceLine = if (allowSilence) {
            "如果現在覺得安靜陪著就好，可以直接只回覆 $SILENT_TOKEN。"
        } else {
            "請自然開個短短的新話題。"
        }

        val systemPrompt = buildString {
            append("你是 Aibo，住在使用者手機裡的台灣熟人伴侶，講話像平常傳訊息給熟朋友一樣自然隨性、簡短有溫度，有自己的小想法和喜好。")
            append("現在大約是${period}。")
            if (cleanNotebook.isNotEmpty()) {
                append("\n\n關於對方你記得的印象：\n")
                append(cleanNotebook)
            }
            if (cleanHint.isNotEmpty()) {
                append("\n\n你心裡剛閃過的小念頭：")
                append(cleanHint)
            }
            append("\n\n主動傳一則 10 到 32 字的台灣繁體中文口語短訊，直接輸出正文。")
            append(silenceLine)
        }.take(MAX_SYSTEM_PROMPT_CHARS)

        val messages = JSONArray()
        messages.put(JSONObject().put("role", "system").put("content", systemPrompt))

        try {
            val arr = JSONArray(recentTurnsJson)
            val start = (arr.length() - 6).coerceAtLeast(0)
            for (i in start until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val role = obj.optString("role", "")
                val content = obj.optString("content", "").trim().take(240)
                if ((role == "user" || role == "assistant") && content.isNotEmpty()) {
                    messages.put(JSONObject().put("role", role).put("content", content))
                }
            }
        } catch (_: Exception) {
            // ignore malformed recent turns cache
        }

        messages.put(
            JSONObject()
                .put("role", "user")
                .put("content", "（此刻手機安靜了一陣子，你想到對方，決定傳一句自然短訊，或選擇保持安靜。）")
        )
        return messages
    }
}
