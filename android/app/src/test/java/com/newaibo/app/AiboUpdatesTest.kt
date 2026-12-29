package com.newaibo.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class AiboUpdatesTest {
    private val sha = "a".repeat(64)
    private fun release(
        name: String = "Aibo (newaibo v0.4.12)",
        url: String = AiboUpdates.DOWNLOAD_PREFIX + "latest-apk/newaibo.apk",
        digest: String = "sha256:$sha",
    ) = """{"name":"$name","assets":[{"name":"newaibo.apk","size":10,"digest":"$digest","browser_download_url":"$url"}]}"""

    @Test
    fun readsOnlyCompleteReleasesFromOurOwnRepository() {
        assertEquals("0.4.12", AiboUpdates.parseRelease(release())?.version)
        assertNull(AiboUpdates.parseRelease(release(url = "https://example.com/newaibo.apk")))
        assertNull(AiboUpdates.parseRelease(release(digest = "null")))
        assertNull(AiboUpdates.parseRelease(release(name = "no version")))
        assertNull(AiboUpdates.parseRelease("""{"name":"v0.4.12","assets":[]}"""))
        assertNull(AiboUpdates.parseRelease("壞掉"))
    }

    @Test
    fun comparesVersionsAsNumbers() {
        assertTrue(AiboUpdates.isNewer("0.4.12", "0.4.9"))
        assertTrue(AiboUpdates.isNewer("0.5.0", "0.4.99"))
        assertFalse(AiboUpdates.isNewer("0.4.12", "0.4.12"))
        assertFalse(AiboUpdates.isNewer("0.4.9", "0.4.12"))
    }

    @Test
    fun keepsOnlyTheFileThatMatchesTheChecksumAndReusesIt() {
        val body = ByteArray(300_000) { (it % 251).toByte() }
        val good = MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }
        val hits = AtomicInteger()
        val server = ServerSocket(0, 5, InetAddress.getLoopbackAddress())
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: IOException) { break }
                socket.use {
                    val request = it.getInputStream().bufferedReader()
                    while (!request.readLine().isNullOrEmpty()) { /* headers */ }
                    hits.incrementAndGet()
                    val head = "HTTP/1.1 200 OK\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                    it.getOutputStream().apply { write(head.toByteArray()); write(body); flush() }
                }
            }
        }
        val dir = Files.createTempDirectory("aibo-update").toFile()
        try {
            val target = File(dir, "update/newaibo.apk")
            val url = "http://127.0.0.1:${server.localPort}/"
            assertThrows(IOException::class.java) {
                AiboUpdates.download(AiboRelease("1", url, body.size.toLong(), sha), target) {}
            }
            assertFalse(target.exists())
            val percents = mutableListOf<Int>()
            val ok = AiboRelease("1", url, body.size.toLong(), good)
            AiboUpdates.download(ok, target) { percents.add(it) }
            assertEquals(good, AiboUpdates.sha256(target))
            assertEquals(100, percents.last())
            AiboUpdates.download(ok, target) {}
            assertEquals(2, hits.get())
        } finally {
            server.close()
            dir.deleteRecursively()
        }
    }
}
