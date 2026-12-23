package com.newaibo.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResultLauncher
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.max

data class SleepInput(
    val startTimeMs: Long,
    val endTimeMs: Long,
)

data class HealthSummary(
    val available: Boolean,
    val status: String,
    val sleepDurationMin: Long? = null,
    val wakeTimeMs: Long? = null,
    val todaySteps: Long? = null,
)

/**
 * Pure Kotlin aggregator producing strictly minimal scalar summaries (no raw health records JSON).
 */
object AiboHealthAggregator {
    fun summarize(sleeps: List<SleepInput>, stepCounts: List<Long>): HealthSummary {
        val latestSleep = sleeps
            .filter { it.endTimeMs > it.startTimeMs }
            .maxByOrNull { it.endTimeMs }

        val sleepDurationMin = latestSleep?.let {
            max(1L, (it.endTimeMs - it.startTimeMs) / 60_000L)
        }
        val wakeTimeMs = latestSleep?.endTimeMs

        val validSteps = stepCounts.filter { it > 0L }
        val todaySteps = if (validSteps.isNotEmpty()) validSteps.sum() else null

        return HealthSummary(
            available = true,
            status = "ok",
            sleepDurationMin = sleepDurationMin,
            wakeTimeMs = wakeTimeMs,
            todaySteps = todaySteps,
        )
    }
}

@CapacitorPlugin(name = "AiboHealth")
class AiboHealthPlugin : Plugin() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var permissionLauncher: ActivityResultLauncher<Set<String>>? = null
    private var pendingPermCall: PluginCall? = null

    private val readSleepPerm = HealthPermission.getReadPermission(SleepSessionRecord::class)
    private val readStepsPerm = HealthPermission.getReadPermission(StepsRecord::class)
    private val readOnlyPermissions = setOf(readSleepPerm, readStepsPerm)

    override fun load() {
        super.load()
        try {
            val contract = PermissionController.createRequestPermissionResultContract()
            permissionLauncher = bridge.activity.registerForActivityResult(contract) { granted ->
                val call = pendingPermCall
                pendingPermCall = null
                if (call != null) {
                    val sleepOk = granted.contains(readSleepPerm)
                    val stepsOk = granted.contains(readStepsPerm)
                    call.resolve(
                        JSObject()
                            .put("granted", sleepOk || stepsOk)
                            .put("sleepGranted", sleepOk)
                            .put("stepsGranted", stepsOk)
                    )
                }
            }
        } catch (_: Exception) {
            permissionLauncher = null
        }
    }

    @PluginMethod
    fun checkStatus(call: PluginCall) {
        when (HealthConnectClient.getSdkStatus(context)) {
            HealthConnectClient.SDK_AVAILABLE -> {
                scope.launch {
                    try {
                        val client = HealthConnectClient.getOrCreate(context)
                        val granted = client.permissionController.getGrantedPermissions()
                        val sleepOk = granted.contains(readSleepPerm)
                        val stepsOk = granted.contains(readStepsPerm)
                        call.resolve(
                            JSObject()
                                .put("available", true)
                                .put("status", "available")
                                .put("granted", sleepOk || stepsOk)
                                .put("sleepGranted", sleepOk)
                                .put("stepsGranted", stepsOk)
                        )
                    } catch (_: Exception) {
                        call.resolve(unavailablePayload("unavailable", available = true))
                    }
                }
            }
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> {
                call.resolve(unavailablePayload("update_required", available = false))
            }
            else -> {
                call.resolve(unavailablePayload("unavailable", available = false))
            }
        }
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        if (HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) {
            call.resolve(
                JSObject()
                    .put("granted", false)
                    .put("sleepGranted", false)
                    .put("stepsGranted", false)
                    .put("status", "unavailable")
            )
            return
        }
        val launcher = permissionLauncher
        if (launcher == null) {
            call.resolve(
                JSObject()
                    .put("granted", false)
                    .put("sleepGranted", false)
                    .put("stepsGranted", false)
                    .put("status", "unavailable")
            )
            return
        }
        pendingPermCall = call
        bridge.activity.runOnUiThread {
            try {
                launcher.launch(readOnlyPermissions)
            } catch (_: Exception) {
                pendingPermCall = null
                call.resolve(
                    JSObject()
                        .put("granted", false)
                        .put("sleepGranted", false)
                        .put("stepsGranted", false)
                        .put("status", "unavailable")
                )
            }
        }
    }

    @PluginMethod
    fun openHealthConnectSettings(call: PluginCall) {
        val action = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            "android.health.connect.action.HEALTH_HOME_SETTINGS"
        } else {
            "androidx.health.ACTION_HEALTH_CONNECT_SETTINGS"
        }
        val opened = tryStart(Intent(action)) ||
            tryStart(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=com.google.android.apps.healthdata")))
        call.resolve(JSObject().put("opened", opened))
    }

    @PluginMethod
    fun readSummary(call: PluginCall) {
        if (HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) {
            call.resolve(JSObject().put("available", false).put("status", "unavailable"))
            return
        }
        scope.launch {
            try {
                val client = HealthConnectClient.getOrCreate(context)
                val granted = client.permissionController.getGrantedPermissions()
                val sleepOk = granted.contains(readSleepPerm)
                val stepsOk = granted.contains(readStepsPerm)
                if (!sleepOk && !stepsOk) {
                    call.resolve(JSObject().put("available", false).put("status", "permission-denied"))
                    return@launch
                }

                val now = Instant.now()
                val sleeps = if (sleepOk) {
                    val sleepStart = now.minus(Duration.ofHours(36))
                    client.readRecords(
                        ReadRecordsRequest(
                            recordType = SleepSessionRecord::class,
                            timeRangeFilter = TimeRangeFilter.between(sleepStart, now),
                        )
                    ).records.map { SleepInput(it.startTime.toEpochMilli(), it.endTime.toEpochMilli()) }
                } else emptyList()

                val steps = if (stepsOk) {
                    val midnight = LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant()
                    client.readRecords(
                        ReadRecordsRequest(
                            recordType = StepsRecord::class,
                            timeRangeFilter = TimeRangeFilter.between(midnight, now),
                        )
                    ).records.map { it.count }
                } else emptyList()

                val summary = AiboHealthAggregator.summarize(sleeps, steps)
                val res = JSObject()
                    .put("available", summary.available)
                    .put("status", summary.status)
                if (summary.sleepDurationMin != null) res.put("sleepDurationMin", summary.sleepDurationMin)
                if (summary.wakeTimeMs != null) res.put("wakeTimeMs", summary.wakeTimeMs)
                if (summary.todaySteps != null) res.put("todaySteps", summary.todaySteps)
                call.resolve(res)
            } catch (_: Exception) {
                call.resolve(JSObject().put("available", false).put("status", "unavailable"))
            }
        }
    }

    private fun unavailablePayload(status: String, available: Boolean): JSObject = JSObject()
        .put("available", available)
        .put("status", status)
        .put("granted", false)
        .put("sleepGranted", false)
        .put("stepsGranted", false)

    private fun tryStart(intent: Intent): Boolean = try {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        true
    } catch (_: Exception) {
        false
    }
}
