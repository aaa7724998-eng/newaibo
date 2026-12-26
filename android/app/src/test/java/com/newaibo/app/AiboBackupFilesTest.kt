package com.newaibo.app

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AiboBackupFilesTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun keepsTheNewestSevenDaysAndIgnoresOtherFiles() {
        val names = (10..18).map { "aibo-backup-2026-12-$it.json" } + "我的筆記.json"
        assertEquals(listOf("aibo-backup-2026-12-11.json", "aibo-backup-2026-12-10.json"), AiboBackupFiles.expired(names))
    }

    @Test
    fun recognisesCopiesRenamedAfterReinstalling() {
        assertEquals("aibo-backup-2026-12-26.json", AiboBackupFiles.canonical("aibo-backup-2026-12-26 (1).json"))
        assertEquals("aibo-backup-2026-12-26.json", AiboBackupFiles.canonical("aibo-backup-2026-12-26.json"))
    }

    @Test
    fun rejectsUnexpectedDates() {
        assertEquals("aibo-backup-2026-12-26.json", AiboBackupFiles.nameFor("2026-12-26"))
        assertNull(AiboBackupFiles.nameFor("../../x"))
    }

    @Test
    fun replacesTheWholeFile() {
        val file = File(folder.root, "backup/aibo-backup.json")
        AiboBackupFiles.writeAtomically(file, "很長的舊內容")
        AiboBackupFiles.writeAtomically(file, "新")
        assertEquals("新", file.readText())
        assertEquals(1, file.parentFile!!.list()!!.size)
    }
}
