package com.newaibo.app

import android.app.backup.BackupManager
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.IOException

/** File naming and rotation, kept free of Android types so it can be unit tested. */
object AiboBackupFiles {
    const val KEEP_DAYS = 7
    private val NAME = Regex("""aibo-backup-\d{4}-\d{2}-\d{2}\.json""")
    private val DATE = Regex("""\d{4}-\d{2}-\d{2}""")

    /** After reinstalling, Android may store today's copy as "name (1).json"; treat it as the same file. */
    fun canonical(name: String): String = name.replace(Regex(""" \(\d+\)(?=\.json$)"""), "")

    fun nameFor(date: String): String? = if (DATE.matches(date)) "aibo-backup-$date.json" else null

    /** Dated copies beyond the newest [KEEP_DAYS]; anything else in the folder is left alone. */
    fun expired(names: List<String>): List<String> =
        names.filter { NAME.matches(it) }.distinct().sortedDescending().drop(KEEP_DAYS)

    /** Replaces the file only after the new content is fully on disk. */
    fun writeAtomically(target: File, content: String) {
        target.parentFile?.mkdirs()
        val temp = File(target.parentFile, "${target.name}.tmp")
        temp.outputStream().use { out ->
            out.write(content.toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        if (!temp.renameTo(target)) throw IOException("backup rename failed")
    }
}

/**
 * Keeps Aibo's memories safe without the user doing anything:
 * a private copy (the only thing Android's encrypted cloud backup may take) and
 * a visible dated copy in Documents/Aibo that survives uninstalling the app.
 */
@CapacitorPlugin(name = "AiboBackup")
class AiboBackupPlugin : Plugin() {
    private fun privateFile() = File(context.filesDir, "backup/aibo-backup.json")

    @PluginMethod
    fun save(call: PluginCall) {
        val json = call.getString("json", "") ?: ""
        val name = AiboBackupFiles.nameFor(call.getString("date", "") ?: "")
        if (json.isBlank() || name == null) {
            call.reject("invalid backup")
            return
        }
        val privateSaved = try {
            AiboBackupFiles.writeAtomically(privateFile(), json)
            BackupManager.dataChanged(context.packageName)
            true
        } catch (_: Exception) {
            false
        }
        val location = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) saveVisibleCopy(name, json) else ""
        } catch (_: Exception) {
            ""
        }
        call.resolve(JSObject().put("privateSaved", privateSaved).put("location", location))
    }

    @PluginMethod
    fun load(call: PluginCall) {
        val json = try {
            privateFile().takeIf { it.isFile }?.readText(Charsets.UTF_8) ?: ""
        } catch (_: Exception) {
            ""
        }
        call.resolve(JSObject().put("json", json))
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun saveVisibleCopy(name: String, json: String): String {
        val folder = "${Environment.DIRECTORY_DOCUMENTS}/Aibo/"
        val resolver = context.contentResolver
        val collection = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        // Only files this installation created are visible here; older installs' copies stay untouched.
        val own = ownCopies(context, collection, folder)
        val uri = own[name] ?: resolver.insert(
            collection,
            ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, "application/json")
                put(MediaStore.MediaColumns.RELATIVE_PATH, folder)
            },
        ) ?: return ""
        val out = resolver.openOutputStream(uri, "wt") ?: return ""
        out.use { it.write(json.toByteArray(Charsets.UTF_8)) }
        for (old in AiboBackupFiles.expired(own.keys.toList() + name)) {
            own[old]?.let { resolver.delete(it, null, null) }
        }
        return folder + name
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun ownCopies(context: Context, collection: Uri, folder: String): Map<String, Uri> {
        val found = mutableMapOf<String, Uri>()
        context.contentResolver.query(
            collection,
            arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME),
            "${MediaStore.MediaColumns.RELATIVE_PATH} = ? AND ${MediaStore.MediaColumns.OWNER_PACKAGE_NAME} = ?",
            arrayOf(folder, context.packageName),
            null,
        )?.use { cursor ->
            while (cursor.moveToNext()) {
                val name = cursor.getString(1) ?: continue
                found[AiboBackupFiles.canonical(name)] = ContentUris.withAppendedId(collection, cursor.getLong(0))
            }
        }
        return found
    }
}
