package local.seshat.app

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private var webViewRef: WebView? = null
  private var pendingShareJson: String? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    captureShareIntent(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    captureShareIntent(intent)
    flushPendingShare()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    webView.postDelayed({ flushPendingShare() }, 300)
  }

  private fun captureShareIntent(intent: Intent?) {
    if (intent?.action != Intent.ACTION_SEND) return
    val mime = intent.type ?: ""
    if (!mime.startsWith("text/")) return
    val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
    if (text.isEmpty() && subject.isEmpty()) return

    val json = JSONObject().apply {
      put("text", text)
      if (subject.isNotEmpty()) put("title", subject)
    }
    pendingShareJson = json.toString()
  }

  private fun flushPendingShare() {
    val payload = pendingShareJson ?: return
    val wv = webViewRef ?: return
    val js = """
      (function(p) {
        window.__SESHAT_PENDING_SHARE__ = p;
        window.dispatchEvent(new CustomEvent('seshat:share', { detail: p }));
      })($payload);
    """.trimIndent()
    wv.post {
      wv.evaluateJavascript(js, null)
    }
    pendingShareJson = null
  }
}
