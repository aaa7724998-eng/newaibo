package com.newaibo.app

import android.Manifest
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.PowerManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.Calendar
import java.util.TimeZone

@CapacitorPlugin(
    name = "AiboAmbient",
    permissions = [
        Permission(strings = [Manifest.permission.ACCESS_COARSE_LOCATION], alias = "coarseLocation"),
        Permission(strings = [Manifest.permission.READ_CALENDAR], alias = "calendar"),
    ],
)
class AiboAmbientPlugin : Plugin() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var lastScreenChangeAtMs: Long = System.currentTimeMillis()
    private var screenReceiverRegistered = false

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_SCREEN_ON || intent?.action == Intent.ACTION_SCREEN_OFF) {
                lastScreenChangeAtMs = System.currentTimeMillis()
            }
        }
    }

    override fun load() {
        super.load()
        try {
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_SCREEN_OFF)
            }
            context.registerReceiver(screenReceiver, filter)
            screenReceiverRegistered = true
        } catch (_: Exception) {
            screenReceiverRegistered = false
        }
    }

    override fun handleOnDestroy() {
        if (screenReceiverRegistered) {
            try {
                context.unregisterReceiver(screenReceiver)
            } catch (_: Exception) {
                // ignore if already unregistered
            }
            screenReceiverRegistered = false
        }
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getBaseContext(call: PluginCall) {
        val nowMs = System.currentTimeMillis()
        val cal = Calendar.getInstance()
        val hour = cal.get(Calendar.HOUR_OF_DAY)
        val dayOfWeek = cal.get(Calendar.DAY_OF_WEEK) // 1=Sun .. 7=Sat
        val isWeekend = dayOfWeek == Calendar.SATURDAY || dayOfWeek == Calendar.SUNDAY
        val period = when (hour) {
            in 0..4 -> "late-night"
            in 5..10 -> "morning"
            in 11..13 -> "noon"
            in 14..17 -> "afternoon"
            in 18..22 -> "evening"
            else -> "night"
        }

        val (batteryPercent, isCharging) = readBattery()
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val screenInteractive = pm?.isInteractive ?: true
        val screenIdleMs = if (screenInteractive) 0L else (nowMs - lastScreenChangeAtMs).coerceAtLeast(0L)
        val dndActive = isDndActive()

        val res = JSObject()
            .put("timestampMs", nowMs)
            .put("localHour", hour)
            .put("dayOfWeek", dayOfWeek - 1) // normalize 0=Sun .. 6=Sat
            .put("isWeekend", isWeekend)
            .put("period", period)
            .put("timeZone", TimeZone.getDefault().id ?: "UTC")
            .put("screenInteractive", screenInteractive)
            .put("screenIdleMs", screenIdleMs)
            .put("dndActive", dndActive)
        if (batteryPercent != null) res.put("batteryPercent", batteryPercent)
        if (isCharging != null) res.put("isCharging", isCharging)
        call.resolve(res)
    }

    @PluginMethod
    fun getPermissionStates(call: PluginCall) {
        val locGranted = AiboLocationWeatherHelper.hasCoarseLocationPermission(context)
        val calGranted = AiboCalendarHelper.hasCalendarPermission(context)
        call.resolve(
            JSObject()
                .put("coarseLocation", if (locGranted) "granted" else "denied")
                .put("calendar", if (calGranted) "granted" else "denied")
        )
    }

    @PluginMethod
    fun requestLocationPermission(call: PluginCall) {
        if (AiboLocationWeatherHelper.hasCoarseLocationPermission(context)) {
            call.resolve(JSObject().put("granted", true))
            return
        }
        requestPermissionForAlias("coarseLocation", call, "locationPermissionCallback")
    }

    @PermissionCallback
    private fun locationPermissionCallback(call: PluginCall) {
        call.resolve(JSObject().put("granted", AiboLocationWeatherHelper.hasCoarseLocationPermission(context)))
    }

    @PluginMethod
    fun requestCalendarPermission(call: PluginCall) {
        if (AiboCalendarHelper.hasCalendarPermission(context)) {
            call.resolve(JSObject().put("granted", true))
            return
        }
        requestPermissionForAlias("calendar", call, "calendarPermissionCallback")
    }

    @PermissionCallback
    private fun calendarPermissionCallback(call: PluginCall) {
        call.resolve(JSObject().put("granted", AiboCalendarHelper.hasCalendarPermission(context)))
    }

    @PluginMethod
    fun getWeatherContext(call: PluginCall) {
        val forceRefresh = call.getBoolean("forceRefresh", false) ?: false
        scope.launch {
            val reading = AiboLocationWeatherHelper.getWeather(context, forceRefresh)
            val res = JSObject()
                .put("available", reading.available)
                .put("status", reading.status)
                .put("isRaining", reading.isRaining)
                .put("rainSoon", reading.rainSoon)
                .put("condition", reading.condition)
                .put("fetchedAtMs", reading.fetchedAtMs)
                .put("fromCache", reading.fromCache)
            if (reading.temperatureC != null) res.put("temperatureC", reading.temperatureC)
            if (reading.tempDelta6hC != null) res.put("tempDelta6hC", reading.tempDelta6hC)
            if (reading.weatherCode != null) res.put("weatherCode", reading.weatherCode)
            call.resolve(res)
        }
    }

    @PluginMethod
    fun getCalendarBusy(call: PluginCall) {
        scope.launch {
            val busy = AiboCalendarHelper.readBusyStatus(context)
            val res = JSObject()
                .put("available", busy.available)
                .put("status", busy.status)
                .put("busyNow", busy.busyNow)
                .put("busyWithin30m", busy.busyWithin30m)
            if (busy.busyUntilMs != null) res.put("busyUntilMs", busy.busyUntilMs)
            if (busy.nextBusyInMin != null) res.put("nextBusyInMin", busy.nextBusyInMin)
            call.resolve(res)
        }
    }

    private fun readBattery(): Pair<Int?, Boolean?> {
        return try {
            val status = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
                ?: return Pair(null, null)
            val level = status.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = status.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            val pct = if (level >= 0 && scale > 0) ((level * 100) / scale).coerceIn(0, 100) else null
            val plug = status.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
            val charging = plug == BatteryManager.BATTERY_STATUS_CHARGING ||
                plug == BatteryManager.BATTERY_STATUS_FULL
            Pair(pct, charging)
        } catch (_: Exception) {
            Pair(null, null)
        }
    }

    private fun isDndActive(): Boolean {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
        val filter = nm.currentInterruptionFilter
        return filter != NotificationManager.INTERRUPTION_FILTER_ALL &&
            filter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN
    }
}
