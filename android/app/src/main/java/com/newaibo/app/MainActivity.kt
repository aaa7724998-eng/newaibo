package com.newaibo.app

import android.content.Intent
import android.os.Bundle
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.getcapacitor.BridgeActivity
import kotlin.math.max
import kotlin.math.roundToInt

data class WindowInsetsSnapshot(
    val top: Int = 0,
    val bottom: Int = 0,
    val ime: Int = 0,
)

class MainActivity : BridgeActivity() {

    companion object {
        const val EXTRA_OPEN_PROACTIVE = "open_proactive"

        @Volatile
        var currentInsets: WindowInsetsSnapshot = WindowInsetsSnapshot()
            private set

        @Volatile
        var pendingOpenProactive: Boolean = false
            private set

        fun consumePendingOpenProactive(): Boolean {
            val wasPending = pendingOpenProactive
            pendingOpenProactive = false
            return wasPending
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(AiboDevicePlugin::class.java)
        registerPlugin(AiboProactivePlugin::class.java)
        registerPlugin(AiboAmbientPlugin::class.java)
        registerPlugin(AiboHealthPlugin::class.java)
        registerPlugin(AiboBackupPlugin::class.java)
        registerPlugin(AiboUpdatePlugin::class.java)
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        setupWindowInsetsListener()
        handleProactiveIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleProactiveIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        pushInsetsToWebView(currentInsets)
        if (pendingOpenProactive) {
            dispatchOpenProactiveEvent()
        }
    }

    private fun setupWindowInsetsListener() {
        val decor = window.decorView
        ViewCompat.setOnApplyWindowInsetsListener(decor) { _, insets ->
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val snapshot = WindowInsetsSnapshot(
                top = (bars.top / density).roundToInt(),
                bottom = (bars.bottom / density).roundToInt(),
                ime = max(0, ((ime.bottom - bars.bottom) / density).roundToInt()),
            )
            currentInsets = snapshot
            pushInsetsToWebView(snapshot)
            insets
        }
        ViewCompat.requestApplyInsets(decor)
    }

    private fun pushInsetsToWebView(snapshot: WindowInsetsSnapshot) {
        val webView = bridge?.webView ?: return
        val js = """
            (function(){
              var r = document.documentElement.style;
              r.setProperty('--safe-top', '${snapshot.top}px');
              r.setProperty('--safe-bottom', '${snapshot.bottom}px');
              r.setProperty('--ime-height', '${snapshot.ime}px');
              window.dispatchEvent(new CustomEvent('aibo:insets', {
                detail: { top: ${snapshot.top}, bottom: ${snapshot.bottom}, ime: ${snapshot.ime} }
              }));
            })();
        """.trimIndent()
        webView.post {
            try {
                webView.evaluateJavascript(js, null)
            } catch (_: Exception) {
                // ignore if WebView is being destroyed
            }
        }
    }

    private fun handleProactiveIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_OPEN_PROACTIVE, false) == true) {
            pendingOpenProactive = true
            intent.removeExtra(EXTRA_OPEN_PROACTIVE)
            dispatchOpenProactiveEvent()
        }
    }

    private fun dispatchOpenProactiveEvent() {
        val webView = bridge?.webView ?: return
        webView.post {
            try {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('aibo:open-proactive'));",
                    null,
                )
            } catch (_: Exception) {
                // ignore if WebView is not ready yet
            }
        }
    }
}
