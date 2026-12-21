package io.github.airtonfa.notas

import android.accounts.Account
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.graphics.Color
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder

/**
 * Notas em tela cheia fixa: abre o Notas publicado (airtonfa.github.io/notas-tab) por dentro.
 * - Barras do Android escondidas; se aparecerem (gesto na borda), ficam por cima e a folha não muda de tamanho.
 * - A faixa de baixo das bordas laterais fica fora do gesto de Voltar, para o braço apoiado não sair da nota.
 * - Login do Google Drive pelo próprio Android; compartilhar e baixar arquivos pelo Android.
 */
class MainActivity : ComponentActivity() {

    companion object {
        const val HOST = "airtonfa.github.io"
        const val ORIGIN = "https://$HOST"
        const val HOME = "$ORIGIN/notas-tab/"
        const val DRIVE_FILE = "https://www.googleapis.com/auth/drive.file"
        // Só estes acessos podem ser pedidos ao Google pelo app
        val SCOPES_OK = setOf(
            DRIVE_FILE, "openid", "email", "profile",
            "https://www.googleapis.com/auth/userinfo.email",
            "https://www.googleapis.com/auth/userinfo.profile"
        )
    }

    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var fullView: View? = null
    private var fullCallback: WebChromeClient.CustomViewCallback? = null
    private var reply: JavaScriptReplyProxy? = null
    private val incoming = HashMap<Int, Incoming>()
    private var authState: String? = null
    private var authScope: String = DRIVE_FILE

    private class Incoming(val file: File, val out: FileOutputStream, val name: String, val type: String, val mode: String)

    // ---------- escolher arquivos (PDF, imagem, backup) ----------
    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        val uris = ArrayList<Uri>()
        val data = r.data
        if (r.resultCode == RESULT_OK && data != null) {
            val clip = data.clipData
            if (clip != null) {
                for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris.add(it) }
            } else {
                data.data?.let { uris.add(it) }
            }
        }
        cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    // ---------- tela do Google (escolher a conta / permitir) ----------
    private val googleConsent = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { r ->
        val state = authState ?: return@registerForActivityResult
        val data = r.data
        if (r.resultCode != RESULT_OK || data == null) {
            authDone(state, null, "access_denied")
            return@registerForActivityResult
        }
        try {
            val res = Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(data)
            authDone(state, res.accessToken, "sem_acesso")
        } catch (e: ApiException) {
            authDone(state, null, "erro_android_${e.statusCode}")
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        authState = savedInstanceState?.getString("authState")
        File(cacheDir, "compartilhar").deleteRecursively()

        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.attributes = window.attributes.apply {
            layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }

        root = FrameLayout(this)
        root.setBackgroundColor(Color.parseColor("#FBFBFA"))
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)

        // A folha só muda de tamanho por causa do teclado. Barras do Android não mexem nela.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, ins ->
            v.setPadding(0, 0, 0, ins.getInsets(WindowInsetsCompat.Type.ime()).bottom)
            WindowInsetsCompat.CONSUMED
        }
        web.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> excludeEdges() }

        setupWeb()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    fullView != null -> fullCallback?.onCustomViewHidden()
                    web.canGoBack() -> web.goBack()
                    else -> moveTaskToBack(true)
                }
            }
        })

        web.loadUrl(HOME)
    }

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
    private fun setupWeb() {
        val s = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        @Suppress("DEPRECATION")
        s.databaseEnabled = true
        s.allowFileAccess = false
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.setSupportZoom(false)
        s.textZoom = 100
        s.useWideViewPort = true
        s.loadWithOverviewMode = false
        s.mediaPlaybackRequiresUserGesture = true
        s.userAgentString = s.userAgentString + " NotasAndroid/1"
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(s, false)
        }
        web.overScrollMode = View.OVER_SCROLL_NEVER
        CookieManager.getInstance().setAcceptCookie(true)

        val origins = setOf(ORIGIN)
        val bridge = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        if (bridge) {
            WebViewCompat.addWebMessageListener(web, "NotasAndroid", origins) { _, message, _, isMainFrame, proxy ->
                if (isMainFrame) {
                    reply = proxy
                    message.data?.let { onBridge(it) }
                }
            }
            val script = assets.open("ponte.js").bufferedReader().use { it.readText() }
            WebViewCompat.addDocumentStartJavaScript(web, script, origins)
        } else {
            Toast.makeText(this, "Atualize o \"Android System WebView\" na Play Store para o backup e o compartilhar funcionarem.", Toast.LENGTH_LONG).show()
        }

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.scheme == "https" && u.host == "accounts.google.com" && (u.path ?: "").startsWith("/o/oauth2")) {
                    if (request.isForMainFrame) {
                        startGoogle(u.toString())
                        return true
                    }
                    return false
                }
                if (u.scheme == "https" && u.host == HOST) return false
                if (!request.isForMainFrame) return false
                openOutside(u)
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    Toast.makeText(this@MainActivity, "Sem conexão. Abra o Notas uma vez com internet; depois ele funciona sem.", Toast.LENGTH_LONG).show()
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                root.removeView(web)
                web.destroy()
                recreate()
                return true
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                val types = p.acceptTypes.flatMap { it.split(",") }.map { it.trim() }.filter { it.contains("/") }.distinct()
                val i = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
                when {
                    types.size > 1 -> { i.type = "*/*"; i.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray()) }
                    types.size == 1 -> i.type = types[0]
                    else -> i.type = "*/*"
                }
                if (p.mode == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                return try {
                    pickFiles.launch(i)
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    false
                }
            }

            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                if (fullView != null) { callback.onCustomViewHidden(); return }
                fullView = view
                fullCallback = callback
                root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }

            override fun onHideCustomView() {
                fullView?.let { root.removeView(it) }
                fullView = null
                fullCallback = null
            }
        }
    }

    // ---------- tela cheia fixa ----------
    private fun hideBars() {
        val c = WindowCompat.getInsetsController(window, window.decorView)
        c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        c.hide(WindowInsetsCompat.Type.systemBars())
    }

    // Faixa de baixo (200 dp, o máximo que o Android aceita) fora do gesto de Voltar das bordas laterais
    private fun excludeEdges() {
        val w = web.width
        val h = web.height
        if (w == 0 || h == 0) return
        val band = (200 * resources.displayMetrics.density).toInt().coerceAtMost(h)
        ViewCompat.setSystemGestureExclusionRects(web, listOf(Rect(0, h - band, w, h)))
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideBars()
    }

    override fun onResume() {
        super.onResume()
        hideBars()
        web.onResume()
    }

    override fun onPause() {
        web.onPause() // a página vê que saiu da tela e grava a nota
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("authState", authState)
    }

    override fun onDestroy() {
        incoming.values.forEach { runCatching { it.out.close() } }
        incoming.clear()
        if (::web.isInitialized) {
            root.removeView(web)
            web.destroy()
        }
        super.onDestroy()
    }

    private fun openOutside(u: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, u))
        } catch (e: Exception) {
            Toast.makeText(this, "Não há app para abrir este link.", Toast.LENGTH_SHORT).show()
        }
    }

    // ---------- mensagens da página ----------
    private fun onBridge(data: String) {
        val m = try { JSONObject(data) } catch (e: Exception) { return }
        when (m.optString("t")) {
            "auth" -> startGoogle(m.optString("url"))
            "file" -> onFilePart(m)
        }
    }

    private fun answer(id: Int, ok: Boolean, msg: String = "", cancel: Boolean = false) {
        val r = JSONObject().put("t", "done").put("id", id).put("ok", ok).put("msg", msg).put("cancel", cancel)
        try { reply?.postMessage(r.toString()) } catch (e: Exception) { }
    }

    private fun safeName(n: String): String {
        val s = n.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]+"), " ").trim().take(120)
        return if (s.isEmpty() || s == "." || s == "..") "arquivo" else s
    }

    private fun onFilePart(m: JSONObject) {
        val id = m.optInt("id")
        if (m.optBoolean("first")) {
            incoming.remove(id)?.let { runCatching { it.out.close() }; it.file.delete() }
            val dir = File(File(cacheDir, "compartilhar"), id.toString() + "-" + System.currentTimeMillis())
            dir.mkdirs()
            val f = File(dir, safeName(m.optString("name", "arquivo")))
            incoming[id] = Incoming(f, FileOutputStream(f), f.name, m.optString("type", "application/octet-stream").ifBlank { "application/octet-stream" }, m.optString("mode"))
        }
        val inc = incoming[id] ?: return
        try {
            inc.out.write(Base64.decode(m.optString("b64"), Base64.DEFAULT))
        } catch (e: Exception) {
            incoming.remove(id)
            runCatching { inc.out.close() }
            inc.file.delete()
            answer(id, false, "Não foi possível preparar o arquivo")
            return
        }
        if (m.optBoolean("last")) {
            incoming.remove(id)
            runCatching { inc.out.close() }
            if (inc.mode == "share") share(inc, id) else save(inc, id)
        }
    }

    private fun share(inc: Incoming, id: Int) {
        try {
            val uri = FileProvider.getUriForFile(this, "$packageName.arquivos", inc.file)
            val send = Intent(Intent.ACTION_SEND)
                .setType(inc.type)
                .putExtra(Intent.EXTRA_STREAM, uri)
                .putExtra(Intent.EXTRA_TITLE, inc.name)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            send.clipData = ClipData.newRawUri(inc.name, uri)
            startActivity(Intent.createChooser(send, inc.name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            answer(id, true)
        } catch (e: Exception) {
            answer(id, false, "Não foi possível compartilhar")
        }
    }

    private fun save(inc: Incoming, id: Int) {
        val res = contentResolver
        var uri: Uri? = null
        try {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, inc.name)
                put(MediaStore.Downloads.MIME_TYPE, inc.type)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            uri = res.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw IllegalStateException("sem lugar")
            res.openOutputStream(uri)!!.use { o -> inc.file.inputStream().use { it.copyTo(o) } }
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            res.update(uri, values, null, null)
            inc.file.delete()
            Toast.makeText(this, "Salvo em Downloads: ${inc.name}", Toast.LENGTH_LONG).show()
            answer(id, true)
        } catch (e: Exception) {
            uri?.let { runCatching { res.delete(it, null, null) } }
            answer(id, false, "Não foi possível salvar em Downloads")
        }
    }

    // ---------- Google Drive: login pelo Android ----------
    // O Notas pede o acesso indo até accounts.google.com. Aqui o app faz o mesmo pedido pelo Android
    // e devolve a resposta à página do mesmo jeito que o Google devolveria (no fim do endereço).
    private fun startGoogle(url: String) {
        val u = Uri.parse(url)
        if (u.scheme != "https" || u.host != "accounts.google.com") return
        val state = u.getQueryParameter("state") ?: return
        val prompt = u.getQueryParameter("prompt") ?: ""
        val hint = u.getQueryParameter("login_hint")
        val asked = (u.getQueryParameter("scope") ?: "").split(' ').filter { it in SCOPES_OK }
        authScope = (if (asked.isEmpty()) listOf(DRIVE_FILE) else asked).joinToString(" ")
        authState = state

        val b = AuthorizationRequest.builder().setRequestedScopes(authScope.split(' ').map { Scope(it) })
        if (!hint.isNullOrBlank() && prompt != "select_account") b.setAccount(Account(hint, "com.google"))
        Identity.getAuthorizationClient(this).authorize(b.build())
            .addOnSuccessListener { r ->
                val pi = r.pendingIntent
                if (r.hasResolution() && pi != null) {
                    if (prompt == "none") {
                        authDone(state, null, "interaction_required")
                    } else {
                        try {
                            googleConsent.launch(IntentSenderRequest.Builder(pi.intentSender).build())
                        } catch (e: Exception) {
                            authDone(state, null, "erro_android")
                        }
                    }
                } else {
                    authDone(state, r.accessToken, "sem_acesso")
                }
            }
            .addOnFailureListener { e ->
                val code = (e as? ApiException)?.statusCode
                authDone(state, null, if (code == 10) "app_android_nao_registrado" else "erro_android" + (code?.let { "_$it" } ?: ""))
            }
    }

    private fun authDone(state: String, token: String?, error: String) {
        if (authState != state) return
        authState = null
        fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
        val frag = if (token != null) {
            "access_token=${enc(token)}&token_type=Bearer&expires_in=3599&scope=${enc(authScope)}&state=${enc(state)}"
        } else {
            "error=${enc(error)}&state=${enc(state)}"
        }
        val cur = web.url ?: ""
        if (cur.startsWith(HOME)) {
            // recarrega a página com a resposta no fim do endereço, como na volta do Google
            web.evaluateJavascript(
                "(function(){history.replaceState(history.state,'',location.pathname+location.search+'#$frag');location.reload();})()",
                null
            )
        } else {
            web.loadUrl("$HOME#$frag")
        }
    }
}
