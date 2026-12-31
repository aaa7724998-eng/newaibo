package com.newaibo.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime

class AiboProactiveWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    companion object {
        const val PREFS_NAME = "newaibo_native_prefs"
        const val CHANNEL_ID = "newaibo_proactive_channel"
        const val WORK_NAME_PERIODIC = "newaibo_proactive_periodic"
        const val MAX_PENDING_MESSAGES = 10
        const val DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
        const val DEFAULT_MODEL = "gemini-3.5-flash-lite"
    }

    override suspend fun doWork(): Result {
        val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val nowMs = System.currentTimeMillis()
        val hour = LocalTime.now().hour
        val isTest = inputData.getBoolean("isTest", false)
        val slot = inputData.getString("slot") ?: AiboProactiveRules.detectSlot(hour)

        val (apiKey, _) = AiboSecretStore.loadApiKey(applicationContext)
        val dndActive = isDndActive(applicationContext)
        val calendarBusy = if (
            prefs.getBoolean("calendarEnabled", false) &&
            AiboCalendarHelper.hasCalendarPermission(applicationContext)
        ) {
            val status = AiboCalendarHelper.readBusyStatus(applicationContext, nowMs)
            status.available && (status.busyNow || status.busyWithin30m)
        } else {
            prefs.getBoolean("calendarBusy", false)
        }

        val today = LocalDate.now()
        val birthdayToday = AiboProactiveRules.isBirthday(
            prefs.getString("birthday", "") ?: "",
            today.monthValue,
            today.dayOfMonth,
        )
        val birthdayGreetingDue = birthdayToday && prefs.getInt("birthdayGreetedYear", 0) != today.year

        val caresJson = prefs.getString("caresJson", "[]") ?: "[]"
        val care = if (birthdayGreetingDue || isTest) null else AiboProactiveRules.pickDueCare(caresJson, nowMs)

        val gate = AiboProactiveRules.evaluateBackgroundGate(
            BgGateInput(
                enabled = prefs.getBoolean("proactiveEnabled", true),
                hasApiKey = apiKey.isNotBlank(),
                quietEnabled = prefs.getBoolean("quietEnabled", true),
                quietStartHour = prefs.getInt("quietStartHour", 23),
                quietEndHour = prefs.getInt("quietEndHour", 8),
                currentHour = hour,
                unansweredStreak = prefs.getInt("unansweredStreak", 0),
                maxUnansweredStreak = prefs.getInt("maxUnansweredStreak", 1),
                nowMs = nowMs,
                nextAllowedAtMs = prefs.getLong("nextAllowedAt", 0L),
                lastActivityAtMs = prefs.getLong("lastActivityAt", nowMs),
                idleThresholdMs = prefs.getLong("idleThresholdMs", 4 * 3_600_000L),
                slot = slot,
                isTest = isTest,
                calendarBusy = calendarBusy,
                birthdayGreetingDue = birthdayGreetingDue,
                hasCare = care != null,
            )
        )

        if (!gate.allowed) {
            if (isTest && gate.skipReason == "no-api-key") {
                val sample = "（測試推播）Aibo 已經準備好囉，填入 API Key 就會自己傳訊息給你。"
                postNotification("Aibo 測試通知", sample, dndActive)
                prefs.edit()
                    .putLong("lastRunAt", nowMs)
                    .putString("lastSkipReason", "")
                    .apply()
                return Result.success()
            }
            prefs.edit()
                .putLong("lastRunAt", nowMs)
                .putString("lastSkipReason", gate.skipReason ?: "skipped")
                .apply()
            return Result.success()
        }

        val baseUrl = (prefs.getString("baseUrl", DEFAULT_BASE_URL) ?: DEFAULT_BASE_URL).trimEnd('/')
        val model = prefs.getString("model", DEFAULT_MODEL) ?: DEFAULT_MODEL
        val reasoningEffort = prefs.getString("reasoningEffort", "none") ?: "none"
        val notebook = prefs.getString("notebook", "") ?: ""
        val recentTurnsJson = prefs.getString("recentTurnsJson", "[]") ?: "[]"
        // Having held back once since you last talked, she speaks up the next time.
        val allowSilence = prefs.getBoolean("allowSilence", true) &&
            prefs.getLong("heldBackAt", 0L) <= prefs.getLong("lastActivityAt", nowMs)

        val messages = AiboProactiveRules.buildBackgroundMessages(
            notebook = notebook,
            recentTurnsJson = recentTurnsJson,
            careText = care?.text ?: "",
            hour = hour,
            allowSilence = if (isTest) false else allowSilence,
            persona = prefs.getString("persona", "") ?: "",
            lifeContext = prefs.getString("lifeContext", "") ?: "",
            dayNote = AiboProactiveRules.dayNote(prefs.getString("dayNotesJson", "{}") ?: "{}", today.toString(), hour),
            dateLabel = "${today.monthValue}/${today.dayOfMonth} ",
            clock = AiboProactiveRules.clockOf(nowMs),
            gapMs = nowMs - prefs.getLong("lastActivityAt", nowMs),
            birthdayToday = birthdayGreetingDue,
        )

        val rawReply = callSingleChatCompletion(
            baseUrl = baseUrl,
            apiKey = apiKey,
            model = model,
            reasoningEffort = reasoningEffort,
            messages = messages,
        )

        if (rawReply == null) {
            prefs.edit()
                .putLong("lastRunAt", nowMs)
                .putString("lastSkipReason", "llm-error")
                .apply()
            return Result.success()
        }

        if (!isTest && allowSilence && AiboProactiveRules.isSilentToken(rawReply)) {
            prefs.edit()
                .putLong("lastRunAt", nowMs)
                .putString("lastSkipReason", "silent")
                .putLong("heldBackAt", nowMs)
                .putString("lastSilentAt", Instant.ofEpochMilli(nowMs).toString())
                .putLong("nextAllowedAt", nowMs + AiboProactiveRules.SILENT_REST_MS)
                .apply()
            return Result.success()
        }

        val cleaned = AiboProactiveRules.cleanProactiveText(rawReply)
        if (cleaned.isEmpty()) {
            prefs.edit()
                .putLong("lastRunAt", nowMs)
                .putString("lastSkipReason", "empty-reply")
                .apply()
            return Result.success()
        }

        // A test push only proves notifications arrive; it is not something she said to you.
        if (!isTest) {
            val source = if (care != null) "curiosity" else "idle"
            val reason = if (care != null) "心裡想著的事：${care.text}" else "背景排程主動問候"
            appendPendingMessage(prefs, cleaned, source, reason, nowMs, care?.id ?: "")
        }

        val prevStreak = prefs.getInt("unansweredStreak", 0)
        prefs.edit()
            .putLong("lastRunAt", nowMs)
            .putString("lastSkipReason", "")
            .putInt("unansweredStreak", if (isTest) prevStreak else prevStreak + 1)
            .putLong(
                "nextAllowedAt",
                if (isTest) {
                    prefs.getLong("nextAllowedAt", 0L)
                } else {
                    nowMs + AiboProactiveRules.cooldownAfterSendMs(prevStreak + 1, prefs.getString("unansweredWaitsJson", "") ?: "")
                },
            )
            .apply {
                if (!isTest) {
                    if (care != null) putString("caresJson", AiboProactiveRules.withoutCare(caresJson, care.id))
                    putString("recentTurnsJson", appendRecentTurn(recentTurnsJson, cleaned))
                    if (birthdayGreetingDue) putInt("birthdayGreetedYear", today.year)
                }
            }
            .apply()

        postNotification(if (isTest) "Aibo（背景測試）" else "Aibo", cleaned, dndActive)
        return Result.success()
    }

    /** Keeps her next background message aware of the one she just sent. */
    private fun appendRecentTurn(recentTurnsJson: String, content: String): String {
        val turns = try { JSONArray(recentTurnsJson) } catch (_: Exception) { JSONArray() }
        return turns.put(JSONObject().put("role", "assistant").put("content", content)).toString()
    }

    private fun callSingleChatCompletion(
        baseUrl: String,
        apiKey: String,
        model: String,
        reasoningEffort: String,
        messages: JSONArray,
    ): String? {
        val endpoint = if (baseUrl.endsWith("/chat/completions")) baseUrl else "$baseUrl/chat/completions"
        val payload = JSONObject().apply {
            put("model", model)
            put("messages", messages)
            put("temperature", 0.85)
            if (reasoningEffort.isNotBlank()) {
                put("reasoning_effort", reasoningEffort)
            }
        }
        return try {
            val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 25_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $apiKey")
            }
            try {
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload.toString()) }
                if (conn.responseCode == 400 && reasoningEffort.isNotBlank()) {
                    // Some models reject reasoning_effort; ask once more without it.
                    return callSingleChatCompletion(baseUrl, apiKey, model, "", messages)
                }
                if (conn.responseCode !in 200..299) return null
                val body = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                val json = JSONObject(body)
                json.optJSONArray("choices")
                    ?.optJSONObject(0)
                    ?.optJSONObject("message")
                    ?.optString("content", "")
                    ?.trim()
            } finally {
                conn.disconnect()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun appendPendingMessage(
        prefs: android.content.SharedPreferences,
        content: String,
        source: String,
        reason: String,
        timestampMs: Long,
        careId: String,
    ) {
        val existing = try {
            JSONArray(prefs.getString("pendingMessagesJson", "[]") ?: "[]")
        } catch (_: Exception) {
            JSONArray()
        }
        val entry = JSONObject()
            .put("content", content)
            .put("source", source)
            .put("reason", reason)
            .put("careId", careId)
            .put("createdAt", Instant.ofEpochMilli(timestampMs).toString())
        existing.put(entry)

        val trimmed = JSONArray()
        val start = (existing.length() - MAX_PENDING_MESSAGES).coerceAtLeast(0)
        for (i in start until existing.length()) {
            trimmed.put(existing.get(i))
        }
        prefs.edit().putString("pendingMessagesJson", trimmed.toString()).apply()
    }

    private fun postNotification(title: String, body: String, silent: Boolean) {
        val nm = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Aibo 主動訊息",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "Aibo 在背景安靜等待時主動傳來的短訊"
            }
            nm.createNotificationChannel(channel)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                applicationContext,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }

        val launchIntent = Intent(applicationContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(MainActivity.EXTRA_OPEN_PROACTIVE, true)
        }
        val pi = PendingIntent.getActivity(
            applicationContext,
            9401,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notif = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_aibo)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            // Do Not Disturb: the message waits quietly, without sound, vibration or a pop-up.
            .setSilent(silent)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()

        NotificationManagerCompat.from(applicationContext).notify(
            (System.currentTimeMillis() % 100_000).toInt(),
            notif,
        )
    }

    private fun isDndActive(ctx: Context): Boolean {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
        val filter = nm.currentInterruptionFilter
        return filter != NotificationManager.INTERRUPTION_FILTER_ALL &&
            filter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN
    }
}
