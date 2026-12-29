package com.newaibo.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

data class AiboRelease(val version: String, val url: String, val size: Long, val sha256: String)

/** Reading, comparing and fetching releases, kept free of Android types so it can be unit tested. */
object AiboUpdates {
    const val RELEASE_API = "https://api.github.com/repos/aaa7724998-eng/newaibo/releases/tags/latest-apk"
    const val DOWNLOAD_PREFIX = "https://github.com/aaa7724998-eng/newaibo/releases/download/"
    private const val APK_NAME = "newaibo.apk"
    private val VERSION = Regex("""v(\d+(?:\.\d+)+)""")
    private val SHA256 = Regex("""sha256:([0-9a-f]{64})""")

    /** Null unless the release is complete: a version, our own download link and a checksum. */
    fun parseRelease(raw: String): AiboRelease? {
        val json = try { JSONObject(raw) } catch (_: Exception) { return null }
        val version = VERSION.find(json.optString("name"))?.groupValues?.get(1) ?: return null
        val assets = json.optJSONArray("assets") ?: return null
        val apk = (0 until assets.length()).mapNotNull { assets.optJSONObject(it) }
            .firstOrNull { it.optString("name") == APK_NAME } ?: return null
        val url = apk.optString("browser_download_url")
        val sha = SHA256.matchEntire(apk.optString("digest"))?.groupValues?.get(1) ?: return null
        val size = apk.optLong("size")
        return if (url.startsWith(DOWNLOAD_PREFIX) && size > 0) AiboRelease(version, url, size, sha) else null
    }

    fun isNewer(candidate: String, current: String): Boolean {
        val a = candidate.split(".").map { it.toIntOrNull() ?: 0 }
        val b = current.split(".").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(a.size, b.size)) {
            val diff = a.getOrElse(i) { 0 }.compareTo(b.getOrElse(i) { 0 })
            if (diff != 0) return diff > 0
        }
        return false
    }

    fun open(url: String): HttpURLConnection = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000
        readTimeout = 30_000
        setRequestProperty("User-Agent", "Aibo-Android")
    }

    fun fetchRelease(url: String = RELEASE_API): AiboRelease? {
        val conn = open(url)
        return try {
            if (conn.responseCode != 200) null
            else parseRelease(conn.inputStream.bufferedReader().use { it.readText() })
        } finally {
            conn.disconnect()
        }
    }

    fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /** The target only ever holds a complete file with the published checksum; an earlier good copy is reused. */
    fun download(release: AiboRelease, target: File, onPercent: (Int) -> Unit) {
        if (target.isFile && target.length() == release.size && sha256(target) == release.sha256) return
        target.parentFile?.mkdirs()
        target.delete()
        val temp = File(target.parentFile, "${target.name}.part")
        val conn = open(release.url)
        try {
            if (conn.responseCode != 200) throw IOException("HTTP ${conn.responseCode}")
            conn.inputStream.use { input ->
                temp.outputStream().use { out ->
                    val buffer = ByteArray(64 * 1024)
                    var done = 0L
                    var shown = -1
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        done += n
                        if (done > release.size) throw IOException("larger than published")
                        out.write(buffer, 0, n)
                        val percent = (done * 100 / release.size).toInt()
                        if (percent != shown) onPercent(percent.also { shown = it })
                    }
                }
            }
            if (sha256(temp) != release.sha256) throw IOException("checksum mismatch")
            if (!temp.renameTo(target)) throw IOException("rename failed")
        } finally {
            conn.disconnect()
            temp.delete()
        }
    }
}

/**
 * Lets her be updated from inside the app. Android itself still asks before installing,
 * and refuses anything not signed with the same key as the installed app.
 */
@CapacitorPlugin(name = "AiboUpdate")
class AiboUpdatePlugin : Plugin() {
    private val installing = AtomicBoolean(false)

    private fun apkFile() = File(context.cacheDir, "update/newaibo.apk")
    private fun installed() = context.packageManager.getPackageInfo(context.packageName, 0)

    @PluginMethod
    fun check(call: PluginCall) {
        val current = installed().versionName ?: ""
        thread(name = "aibo-update-check") {
            val release = try { AiboUpdates.fetchRelease() } catch (_: Exception) { null }
            val available = release != null && AiboUpdates.isNewer(release.version, current)
            if (release != null && !available && !installing.get()) apkFile().delete()
            call.resolve(
                JSObject()
                    .put("current", current)
                    .put("latest", release?.version ?: "")
                    .put("available", available)
                    .put("sizeMb", Math.round((release?.size ?: 0L) / 1_048_576.0))
            )
        }
    }

    /** status: "installing" (Android's own dialog is open), "needs-permission" or "failed". */
    @PluginMethod
    fun install(call: PluginCall) {
        if (!installing.compareAndSet(false, true)) {
            call.resolve(JSObject().put("status", "busy"))
            return
        }
        thread(name = "aibo-update-download") {
            val status = try {
                if (!mayInstall()) "needs-permission" else downloadAndOpen()
            } catch (_: Exception) {
                "failed"
            } finally {
                installing.set(false)
            }
            call.resolve(JSObject().put("status", status))
        }
    }

    private fun mayInstall(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        if (context.packageManager.canRequestPackageInstalls()) return true
        launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
        return false
    }

    private fun downloadAndOpen(): String {
        val release = AiboUpdates.fetchRelease() ?: return "failed"
        val apk = apkFile()
        AiboUpdates.download(release, apk) { percent ->
            notifyListeners("progress", JSObject().put("percent", percent))
        }
        val info = context.packageManager.getPackageArchiveInfo(apk.path, 0)
        val newer = info != null && info.packageName == context.packageName &&
            PackageInfoCompat.getLongVersionCode(info) > PackageInfoCompat.getLongVersionCode(installed())
        if (!newer) {
            apk.delete()
            return "failed"
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
        launch(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        )
        return "installing"
    }

    private fun launch(intent: Intent) {
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}
