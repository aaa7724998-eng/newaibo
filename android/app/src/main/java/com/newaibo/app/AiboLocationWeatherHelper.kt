package com.newaibo.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import kotlin.math.round

/**
 * Anonymized weather summary. Deliberately excludes latitude/longitude coordinates so raw location
 * never enters cache, JS state, logs, or prompts.
 */
data class WeatherReading(
    val available: Boolean,
    val status: String,
    val temperatureC: Double? = null,
    val tempDelta6hC: Double? = null,
    val isRaining: Boolean = false,
    val rainSoon: Boolean = false,
    val weatherCode: Int? = null,
    val condition: String = "unknown",
    val fetchedAtMs: Long = 0L,
    val fromCache: Boolean = false,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("available", available)
        put("status", status)
        if (temperatureC != null) put("temperatureC", temperatureC)
        if (tempDelta6hC != null) put("tempDelta6hC", tempDelta6hC)
        put("isRaining", isRaining)
        put("rainSoon", rainSoon)
        if (weatherCode != null) put("weatherCode", weatherCode)
        put("condition", condition)
        put("fetchedAtMs", fetchedAtMs)
        put("fromCache", fromCache)
    }

    companion object {
        fun fromJson(raw: String?): WeatherReading? {
            if (raw.isNullOrBlank()) return null
            return try {
                val obj = JSONObject(raw)
                WeatherReading(
                    available = obj.optBoolean("available", false),
                    status = obj.optString("status", "unavailable"),
                    temperatureC = if (obj.has("temperatureC") && !obj.isNull("temperatureC")) obj.optDouble("temperatureC") else null,
                    tempDelta6hC = if (obj.has("tempDelta6hC") && !obj.isNull("tempDelta6hC")) obj.optDouble("tempDelta6hC") else null,
                    isRaining = obj.optBoolean("isRaining", false),
                    rainSoon = obj.optBoolean("rainSoon", false),
                    weatherCode = if (obj.has("weatherCode") && !obj.isNull("weatherCode")) obj.optInt("weatherCode") else null,
                    condition = obj.optString("condition", "unknown"),
                    fetchedAtMs = obj.optLong("fetchedAtMs", 0L),
                    fromCache = obj.optBoolean("fromCache", false),
                )
            } catch (_: Exception) {
                null
            }
        }
    }
}

object AiboLocationWeatherHelper {
    const val WEATHER_TTL_MS = 60 * 60_000L
    private const val PREF_WEATHER_CACHE = "ambientWeatherCacheV1"

    fun hasCoarseLocationPermission(context: Context): Boolean =
        ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED

    fun isCacheValid(fetchedAtMs: Long, nowMs: Long, ttlMs: Long = WEATHER_TTL_MS): Boolean {
        if (fetchedAtMs <= 0L) return false
        val age = nowMs - fetchedAtMs
        return age in 0 until ttlMs
    }

    fun isRainCode(code: Int?): Boolean {
        if (code == null) return false
        return code in 51..67 || code in 80..82 || code in 95..99
    }

    fun mapWeatherCondition(code: Int?): String = when (code) {
        null -> "unknown"
        0, 1 -> "clear"
        2, 3 -> "cloudy"
        45, 48 -> "fog"
        in 51..67, in 80..82 -> "rain"
        in 95..99 -> "storm"
        else -> "cloudy"
    }

    fun parseOpenMeteoJson(rawJson: String, nowMs: Long): WeatherReading {
        return try {
            val root = JSONObject(rawJson)
            val current = root.optJSONObject("current")
                ?: return WeatherReading(available = false, status = "unavailable", fetchedAtMs = nowMs)

            val temp = if (current.has("temperature_2m") && !current.isNull("temperature_2m")) {
                round1(current.optDouble("temperature_2m"))
            } else null
            val precip = current.optDouble("precipitation", 0.0)
            val code = if (current.has("weather_code") && !current.isNull("weather_code")) {
                current.optInt("weather_code")
            } else null
            val isRaining = precip > 0.1 || isRainCode(code)

            var tempDelta6h: Double? = null
            var rainSoon = false
            val hourly = root.optJSONObject("hourly")
            if (hourly != null) {
                val hTemps = hourly.optJSONArray("temperature_2m")
                if (temp != null && hTemps != null && hTemps.length() > 0) {
                    var maxAbsDelta = 0.0
                    var bestDelta: Double? = null
                    val limit = minOf(6, hTemps.length())
                    for (i in 0 until limit) {
                        if (hTemps.isNull(i)) continue
                        val d = round1(hTemps.optDouble(i) - temp)
                        if (kotlin.math.abs(d) >= maxAbsDelta) {
                            maxAbsDelta = kotlin.math.abs(d)
                            bestDelta = d
                        }
                    }
                    tempDelta6h = bestDelta
                }
                val hRainProb = hourly.optJSONArray("precipitation_probability")
                if (hRainProb != null) {
                    val limit = minOf(6, hRainProb.length())
                    for (i in 0 until limit) {
                        if (!hRainProb.isNull(i) && hRainProb.optInt(i, 0) >= 60) {
                            rainSoon = true
                            break
                        }
                    }
                }
            }

            WeatherReading(
                available = true,
                status = "ok",
                temperatureC = temp,
                tempDelta6hC = tempDelta6h,
                isRaining = isRaining,
                rainSoon = rainSoon,
                weatherCode = code,
                condition = mapWeatherCondition(code),
                fetchedAtMs = nowMs,
                fromCache = false,
            )
        } catch (_: Exception) {
            WeatherReading(available = false, status = "unavailable", fetchedAtMs = nowMs)
        }
    }

    fun fetchWithCache(
        hasPermission: Boolean,
        nowMs: Long,
        forceRefresh: Boolean,
        cached: WeatherReading?,
        fetcher: () -> WeatherReading?,
    ): WeatherReading {
        if (!hasPermission) {
            return WeatherReading(available = false, status = "permission-denied", fetchedAtMs = nowMs)
        }
        if (!forceRefresh && cached != null && cached.available && isCacheValid(cached.fetchedAtMs, nowMs)) {
            return cached.copy(fromCache = true, status = "cached")
        }
        val fresh = fetcher()
        if (fresh != null && fresh.available) {
            return fresh.copy(fromCache = false, status = "ok")
        }
        return WeatherReading(available = false, status = "unavailable", fetchedAtMs = nowMs)
    }

    fun getWeather(context: Context, forceRefresh: Boolean = false): WeatherReading {
        val nowMs = System.currentTimeMillis()
        val prefs = context.getSharedPreferences(AiboProactiveWorker.PREFS_NAME, Context.MODE_PRIVATE)
        val cached = WeatherReading.fromJson(prefs.getString(PREF_WEATHER_CACHE, null))
        val granted = hasCoarseLocationPermission(context)

        val result = fetchWithCache(granted, nowMs, forceRefresh, cached) {
            val loc = readCoarseLocationOnly(context) ?: return@fetchWithCache null
            val raw = fetchOpenMeteo(loc.latitude, loc.longitude) ?: return@fetchWithCache null
            val parsed = parseOpenMeteoJson(raw, nowMs)
            if (parsed.available) {
                prefs.edit().putString(PREF_WEATHER_CACHE, parsed.toJson().toString()).apply()
            }
            parsed
        }
        return result
    }

    @SuppressLint("MissingPermission")
    private fun readCoarseLocationOnly(context: Context): Location? {
        return try {
            val lm = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
            // Strictly coarse providers only: never invoke GPS_PROVIDER.
            val providers = listOf(LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)
            var best: Location? = null
            for (p in providers) {
                try {
                    val loc = lm.getLastKnownLocation(p) ?: continue
                    if (best == null || loc.time > best.time) best = loc
                } catch (_: Exception) {
                    // ignore unavailable provider
                }
            }
            best
        } catch (_: Exception) {
            null
        }
    }

    private fun fetchOpenMeteo(lat: Double, lon: Double): String? {
        val urlStr = String.format(
            Locale.US,
            "https://api.open-meteo.com/v1/forecast?latitude=%.2f&longitude=%.2f&current=temperature_2m,precipitation,weather_code&hourly=temperature_2m,precipitation_probability&forecast_hours=6&timezone=auto",
            lat,
            lon,
        )
        return try {
            val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8_000
                readTimeout = 10_000
            }
            try {
                if (conn.responseCode !in 200..299) return null
                BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
            } finally {
                conn.disconnect()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun round1(value: Double): Double = round(value * 10.0) / 10.0
}
