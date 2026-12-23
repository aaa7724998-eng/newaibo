package com.newaibo.app

import android.Manifest
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

@CapacitorPlugin(
    name = "AiboDevice",
    permissions = [
        Permission(
            strings = [Manifest.permission.POST_NOTIFICATIONS],
            alias = "notifications",
        )
    ],
)
class AiboDevicePlugin : Plugin() {

    companion object {
        const val PREF_HAPTICS_ENABLED = "hapticsEnabled"
    }

    @PluginMethod
    fun saveApiKey(call: PluginCall) {
        val apiKey = call.getString("apiKey", "") ?: ""
        val mode = AiboSecretStore.saveApiKey(context, apiKey)
        call.resolve(JSObject().put("storageMode", mode))
    }

    @PluginMethod
    fun loadApiKey(call: PluginCall) {
        val (apiKey, mode) = AiboSecretStore.loadApiKey(context)
        call.resolve(JSObject().put("apiKey", apiKey).put("storageMode", mode))
    }

    @PluginMethod
    fun clearApiKey(call: PluginCall) {
        AiboSecretStore.clearApiKey(context)
        call.resolve(JSObject().put("cleared", true))
    }

    @PluginMethod
    fun setHapticsEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled", true) ?: true
        val prefs = context.getSharedPreferences(AiboProactiveWorker.PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putBoolean(PREF_HAPTICS_ENABLED, enabled).apply()
        call.resolve(JSObject().put("enabled", enabled))
    }

    @PluginMethod
    fun haptic(call: PluginCall) {
        val kind = call.getString("kind", "pat") ?: "pat"
        val prefs = context.getSharedPreferences(AiboProactiveWorker.PREFS_NAME, Context.MODE_PRIVATE)
        val enabled = prefs.getBoolean(PREF_HAPTICS_ENABLED, true)
        if (!enabled || isDndActive(context)) {
            call.resolve(JSObject().put("played", false))
            return
        }
        val vibrator = getVibrator(context)
        if (vibrator == null || !vibrator.hasVibrator()) {
            call.resolve(JSObject().put("played", false))
            return
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val effect = when (kind) {
                    "feed" -> VibrationEffect.startComposition()
                        .addPrimitive(VibrationEffect.Composition.PRIMITIVE_LOW_TICK, 0.55f, 0)
                        .addPrimitive(VibrationEffect.Composition.PRIMITIVE_LOW_TICK, 0.8f, 65)
                        .compose()
                    "proactive" -> VibrationEffect.startComposition()
                        .addPrimitive(VibrationEffect.Composition.PRIMITIVE_LOW_TICK, 0.45f, 0)
                        .compose()
                    else -> VibrationEffect.startComposition()
                        .addPrimitive(VibrationEffect.Composition.PRIMITIVE_LOW_TICK, 0.65f, 0)
                        .compose()
                }
                vibrator.vibrate(effect)
            } else {
                val ms = when (kind) {
                    "feed" -> 32L
                    "proactive" -> 16L
                    else -> 22L
                }
                vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
            }
            call.resolve(JSObject().put("played", true))
        } catch (_: Exception) {
            call.resolve(JSObject().put("played", false))
        }
    }

    @PluginMethod
    fun getKeepAliveStatus(call: PluginCall) {
        val prefs = context.getSharedPreferences(AiboProactiveWorker.PREFS_NAME, Context.MODE_PRIVATE)
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val ignoringBattery = pm.isIgnoringBatteryOptimizations(context.packageName)
        val notificationsGranted = isNotificationsGranted(context)
        val dndActive = isDndActive(context)
        val manufacturer = Build.MANUFACTURER ?: ""
        val model = Build.MODEL ?: ""
        val isHyperOs = manufacturer.contains("xiaomi", ignoreCase = true) ||
            manufacturer.contains("redmi", ignoreCase = true) ||
            manufacturer.contains("poco", ignoreCase = true)

        val res = JSObject()
            .put("isIgnoringBatteryOptimizations", ignoringBattery)
            .put("notificationsGranted", notificationsGranted)
            .put("dndActive", dndActive)
            .put("hapticsEnabled", prefs.getBoolean(PREF_HAPTICS_ENABLED, true))
            .put("isXiaomiHyperOs", isHyperOs)
            .put("manufacturer", manufacturer)
            .put("model", model)
            .put("sdkInt", Build.VERSION.SDK_INT)
        call.resolve(res)
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            call.resolve(JSObject().put("granted", isNotificationsGranted(context)))
            return
        }
        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            call.resolve(JSObject().put("granted", true))
            return
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback")
    }

    @PermissionCallback
    private fun notificationPermissionCallback(call: PluginCall) {
        val granted = getPermissionState("notifications") == PermissionState.GRANTED ||
            isNotificationsGranted(context)
        call.resolve(JSObject().put("granted", granted))
    }

    @PluginMethod
    fun openBatteryOptimizationSettings(call: PluginCall) {
        val opened = launchFirstAvailable(
            Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:${context.packageName}")
            },
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
            appDetailsIntent(),
        )
        call.resolve(JSObject().put("opened", opened))
    }

    @PluginMethod
    fun openHyperOsAutostartSettings(call: PluginCall) {
        val opened = launchFirstAvailable(
            Intent().apply {
                component = ComponentName(
                    "com.miui.securitycenter",
                    "com.miui.permcenter.autostart.AutoStartManagementActivity",
                )
            },
            Intent().apply {
                component = ComponentName(
                    "com.miui.securitycenter",
                    "com.miui.powerkeeper.ui.HiddenAppsConfigActivity",
                )
                putExtra("package_name", context.packageName)
                putExtra("package_label", context.applicationInfo.loadLabel(context.packageManager).toString())
            },
            appDetailsIntent(),
        )
        call.resolve(JSObject().put("opened", opened))
    }

    @PluginMethod
    fun openHyperOsBatterySaverSettings(call: PluginCall) {
        val opened = launchFirstAvailable(
            Intent().apply {
                component = ComponentName(
                    "com.miui.powerkeeper",
                    "com.miui.powerkeeper.ui.HiddenAppsConfigActivity",
                )
                putExtra("package_name", context.packageName)
                putExtra("package_label", context.applicationInfo.loadLabel(context.packageManager).toString())
            },
            Intent().apply {
                component = ComponentName(
                    "com.miui.securitycenter",
                    "com.miui.powerkeeper.ui.HiddenAppsConfigActivity",
                )
                putExtra("package_name", context.packageName)
                putExtra("package_label", context.applicationInfo.loadLabel(context.packageManager).toString())
            },
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
            appDetailsIntent(),
        )
        call.resolve(JSObject().put("opened", opened))
    }

    @PluginMethod
    fun getWindowInsets(call: PluginCall) {
        val s = MainActivity.currentInsets
        call.resolve(JSObject().put("top", s.top).put("bottom", s.bottom).put("ime", s.ime))
    }

    override fun handleOnPause() {
        super.handleOnPause()
        notifyListeners("appStateChange", JSObject().put("isActive", false))
    }

    override fun handleOnResume() {
        super.handleOnResume()
        notifyListeners("appStateChange", JSObject().put("isActive", true))
    }

    private fun appDetailsIntent(): Intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${context.packageName}")
    }

    private fun launchFirstAvailable(vararg intents: Intent): Boolean {
        for (intent in intents) {
            try {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
                return true
            } catch (_: Exception) {
                // try next fallback intent
            }
        }
        return false
    }

    private fun getVibrator(ctx: Context): Vibrator? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    }

    private fun isNotificationsGranted(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        }
        return true
    }

    internal fun isDndActive(ctx: Context): Boolean {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
        val filter = nm.currentInterruptionFilter
        return filter != NotificationManager.INTERRUPTION_FILTER_ALL &&
            filter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN
    }
}
