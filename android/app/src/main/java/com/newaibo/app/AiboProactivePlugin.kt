package com.newaibo.app

import android.content.Context
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import java.util.concurrent.TimeUnit

@CapacitorPlugin(name = "AiboProactive")
class AiboProactivePlugin : Plugin() {

    @PluginMethod
    fun syncState(call: PluginCall) {
        val prefs = context.getSharedPreferences(AiboProactiveWorker.PREFS_NAME, Context.MODE_PRIVATE)
        val enabled = call.getBoolean("enabled", true) ?: true
        val quietEnabled = call.getBoolean("quietEnabled", true) ?: true
        val quietStartHour = call.getInt("quietStartHour", 23) ?: 23
        val quietEndHour = call.getInt("quietEndHour", 8) ?: 8
        val allowSilence = call.getBoolean("allowSilence", true) ?: true
        val unansweredStreak = call.getInt("unansweredStreak", 0) ?: 0
        val maxUnansweredStreak = call.getInt("maxUnansweredStreak", 1) ?: 1
        val nextAllowedAt = call.getLong("nextAllowedAt", 0L) ?: 0L
        val lastActivityAt = call.getLong("lastActivityAt", System.currentTimeMillis()) ?: System.currentTimeMillis()
        val idleThresholdMs = call.getLong("idleThresholdMs", 45 * 60_000L) ?: (45 * 60_000L)
        val baseUrl = call.getString("baseUrl", AiboProactiveWorker.DEFAULT_BASE_URL)
            ?: AiboProactiveWorker.DEFAULT_BASE_URL
        val model = call.getString("model", AiboProactiveWorker.DEFAULT_MODEL)
            ?: AiboProactiveWorker.DEFAULT_MODEL
        val reasoningEffort = call.getString("reasoningEffort", "none") ?: "none"
        val notebook = call.getString("notebook", "") ?: ""
        val recentTurnsJson = call.getString("recentTurnsJson", "[]") ?: "[]"
        val caresJson = call.getString("caresJson", "[]") ?: "[]"
        val persona = call.getString("persona", "") ?: ""
        val lifeContext = call.getString("lifeContext", "") ?: ""
        val dayNotesJson = call.getString("dayNotesJson", "{}") ?: "{}"
        val unansweredWaitsJson = call.getString("unansweredWaitsJson", "") ?: ""
        val birthday = call.getString("birthday", "") ?: ""
        val calendarBusy = call.getBoolean("calendarBusy", false) ?: false
        val calendarEnabled = call.getBoolean("calendarEnabled", false) ?: false

        prefs.edit()
            .putBoolean("proactiveEnabled", enabled)
            .putBoolean("quietEnabled", quietEnabled)
            .putInt("quietStartHour", AiboProactiveRules.normalizeHour(quietStartHour))
            .putInt("quietEndHour", AiboProactiveRules.normalizeHour(quietEndHour))
            .putBoolean("allowSilence", allowSilence)
            .putInt("unansweredStreak", unansweredStreak.coerceAtLeast(0))
            .putInt("maxUnansweredStreak", maxUnansweredStreak.coerceAtLeast(1))
            .putLong("nextAllowedAt", nextAllowedAt.coerceAtLeast(0L))
            .putLong("lastActivityAt", lastActivityAt.coerceAtLeast(0L))
            .putLong("idleThresholdMs", idleThresholdMs.coerceAtLeast(0L))
            .putString("baseUrl", baseUrl)
            .putString("model", model)
            .putString("reasoningEffort", reasoningEffort)
            .putString("notebook", notebook.take(450))
            .putString("recentTurnsJson", recentTurnsJson)
            .putString("caresJson", caresJson)
            .putString("persona", persona.take(900))
            .putString("lifeContext", lifeContext.take(260))
            .putString("dayNotesJson", dayNotesJson)
            .putString("unansweredWaitsJson", unansweredWaitsJson)
            .putString("birthday", birthday.take(5))
            .putBoolean("calendarBusy", calendarBusy)
            .putBoolean("calendarEnabled", calendarEnabled)
            .apply()

        val wm = WorkManager.getInstance(context)
        if (!enabled) {
            wm.cancelUniqueWork(AiboProactiveWorker.WORK_NAME_PERIODIC)
        } else {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val periodic = PeriodicWorkRequestBuilder<AiboProactiveWorker>(30, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
            wm.enqueueUniquePeriodicWork(
                AiboProactiveWorker.WORK_NAME_PERIODIC,
                ExistingPeriodicWorkPolicy.UPDATE,
                periodic,
            )
        }
        call.resolve(JSObject().put("synced", true).put("enabled", enabled))
    }

    @PluginMethod
    fun consumePendingMessages(call: PluginCall) {
        val prefs = context.getSharedPreferences(AiboProactiveWorker.PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString("pendingMessagesJson", "[]") ?: "[]"
        prefs.edit().putString("pendingMessagesJson", "[]").apply()
        MainActivity.consumePendingOpenProactive()

        val out = JSArray()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                out.put(
                    JSObject()
                        .put("content", obj.optString("content", ""))
                        .put("source", obj.optString("source", "idle"))
                        .put("reason", obj.optString("reason", ""))
                        .put("createdAt", obj.optString("createdAt", ""))
                        .put("careId", obj.optString("careId", ""))
                )
            }
        } catch (_: Exception) {
            // return empty array on malformed JSON
        }
        call.resolve(JSObject().put("messages", out))
    }

    @PluginMethod
    fun triggerTestNotification(call: PluginCall) {
        val req = OneTimeWorkRequestBuilder<AiboProactiveWorker>()
            .setInputData(Data.Builder().putBoolean("isTest", true).build())
            .build()
        WorkManager.getInstance(context).enqueue(req)
        call.resolve(JSObject().put("enqueued", true))
    }

    @PluginMethod
    fun getBackgroundStatus(call: PluginCall) {
        val prefs = context.getSharedPreferences(AiboProactiveWorker.PREFS_NAME, Context.MODE_PRIVATE)
        val pendingCount = try {
            JSONArray(prefs.getString("pendingMessagesJson", "[]") ?: "[]").length()
        } catch (_: Exception) {
            0
        }
        call.resolve(
            JSObject()
                .put("enabled", prefs.getBoolean("proactiveEnabled", true))
                .put("lastRunAt", prefs.getLong("lastRunAt", 0L))
                .put("lastSkipReason", prefs.getString("lastSkipReason", "") ?: "")
                .put("pendingCount", pendingCount)
        )
    }
}
