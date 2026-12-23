package com.newaibo.app

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CalendarContract
import androidx.core.content.ContextCompat
import kotlin.math.ceil

data class CalendarSlot(
    val beginMs: Long,
    val endMs: Long,
    val availability: Int,
)

data class CalendarBusyResult(
    val available: Boolean,
    val status: String,
    val busyNow: Boolean = false,
    val busyWithin30m: Boolean = false,
    val busyUntilMs: Long? = null,
    val nextBusyInMin: Int? = null,
)

/**
 * Strictly privacy-minimal calendar helper: queries ONLY BEGIN, END, and AVAILABILITY from
 * CalendarContract.Instances. Never reads event TITLE, DESCRIPTION, EVENT_LOCATION, or attendees.
 */
object AiboCalendarHelper {
    const val COL_BEGIN = "begin"
    const val COL_END = "end"
    const val COL_AVAILABILITY = "availability"
    const val AVAILABILITY_BUSY = 0
    const val LOOKAHEAD_MS = 30 * 60_000L

    val PROJECTION: Array<String> = arrayOf(
        COL_BEGIN,
        COL_END,
        COL_AVAILABILITY,
    )

    fun hasCalendarPermission(context: Context): Boolean =
        ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_CALENDAR,
        ) == PackageManager.PERMISSION_GRANTED

    fun evaluateBusySlots(
        slots: List<CalendarSlot>,
        nowMs: Long,
        lookaheadMs: Long = LOOKAHEAD_MS,
    ): CalendarBusyResult {
        val busySlots = slots.filter { it.availability == AVAILABILITY_BUSY && it.endMs > it.beginMs }
        var busyNow = false
        var busyUntilMs: Long? = null
        var nextBusyInMin: Int? = null
        val horizon = nowMs + lookaheadMs.coerceAtLeast(0L)

        for (slot in busySlots) {
            if (slot.beginMs <= nowMs && slot.endMs > nowMs) {
                busyNow = true
                busyUntilMs = if (busyUntilMs == null) slot.endMs else maxOf(busyUntilMs, slot.endMs)
            } else if (slot.beginMs > nowMs && slot.beginMs <= horizon) {
                val mins = ceil((slot.beginMs - nowMs).toDouble() / 60_000.0).toInt().coerceAtLeast(1)
                nextBusyInMin = if (nextBusyInMin == null) mins else minOf(nextBusyInMin, mins)
            }
        }

        return CalendarBusyResult(
            available = true,
            status = "ok",
            busyNow = busyNow,
            busyWithin30m = nextBusyInMin != null,
            busyUntilMs = busyUntilMs,
            nextBusyInMin = nextBusyInMin,
        )
    }

    fun readBusyStatus(context: Context, nowMs: Long = System.currentTimeMillis()): CalendarBusyResult {
        if (!hasCalendarPermission(context)) {
            return CalendarBusyResult(available = false, status = "permission-denied")
        }
        return try {
            val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
            ContentUris.appendId(builder, nowMs)
            ContentUris.appendId(builder, nowMs + LOOKAHEAD_MS)

            val slots = mutableListOf<CalendarSlot>()
            context.contentResolver.query(
                builder.build(),
                PROJECTION,
                null,
                null,
                null,
            )?.use { cursor ->
                val beginIdx = cursor.getColumnIndex(COL_BEGIN)
                val endIdx = cursor.getColumnIndex(COL_END)
                val availIdx = cursor.getColumnIndex(COL_AVAILABILITY)
                if (beginIdx < 0 || endIdx < 0 || availIdx < 0) return@use
                while (cursor.moveToNext()) {
                    slots.add(
                        CalendarSlot(
                            beginMs = cursor.getLong(beginIdx),
                            endMs = cursor.getLong(endIdx),
                            availability = cursor.getInt(availIdx),
                        )
                    )
                }
            }
            evaluateBusySlots(slots, nowMs, LOOKAHEAD_MS)
        } catch (_: Exception) {
            CalendarBusyResult(available = false, status = "unavailable")
        }
    }
}
