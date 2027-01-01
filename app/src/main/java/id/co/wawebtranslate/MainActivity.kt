package id.co.wawebtranslate

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Message
import android.util.Log
import android.view.Menu
import android.view.MenuItem
import android.webkit.CookieManager
import android.provider.MediaStore
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.ValueCallback
import android.widget.Toast
import org.json.JSONObject
import java.io.File

/**
 * 主界面 = 全屏 WebView 加载 WhatsApp Web（桌面 UA），
 * 页面加载完成后注入 shim + background + content.css + content.js（"插件"）。
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    // 网页通话等待用户授予摄像头/麦克风时挂起的 PermissionRequest
    private var pendingWebPerm: PermissionRequest? = null
    // 网页 <input type=file>（照片和视频 / 音频 / 文档）转交原生选图器时挂起的回调
    private var fileChooserCb: ValueCallback<Array<Uri>>? = null
    private lateinit var bridge: WtBridge

    companion object {
        const val TAG = "WT"
        const val WA_URL = "https://web.whatsapp.com/"
        const val REQ_FILE = 73   // onShowFileChooser → startActivityForResult
        // WhatsApp Web 认桌面 UA；WebView 自带 UA 含 "wv" 会被拒
        const val DESKTOP_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
    }

    object Assets {
        @Volatile private var mainBundle: String? = null
        @Volatile private var popupBundle: String? = null

        private fun read(ctx: Context, path: String): String =
            ctx.assets.open(path).bufferedReader(Charsets.UTF_8).use { it.readText() }

        /** 主页面注入包：viewport 适配 → shim → background → content.css(转 style) → content.js */
        fun main(ctx: Context): String = mainBundle ?: synchronized(this) {
            mainBundle ?: run {
                val sb = StringBuilder()
                // 手机版布局：viewport 管理 + 单栏 CSS（mobile.js 依据登录态切换
                // width=1024 缩放 / 设备宽度；WA 改写 viewport 会被轮询纠正）
                sb.append("(function(){var s=document.createElement('style');s.textContent=")
                  .append(JSONObject.quote(read(ctx, "wt/mobile.css")))
                  .append(";(document.head||document.documentElement).appendChild(s);})();\n")
                sb.append(read(ctx, "wt/shim.js")).append("\n;\n")
                sb.append(read(ctx, "wt/background.js")).append("\n;\n")
                val css = read(ctx, "wt/content.css")
                sb.append("(function(){var s=document.createElement('style');s.textContent=")
                  .append(JSONObject.quote(css))
                  .append(";(document.head||document.documentElement).appendChild(s);})();\n")
                sb.append(read(ctx, "wt/content.js")).append("\n;\n")
                sb.append(read(ctx, "wt/mobile.js"))
                sb.toString().also { mainBundle = it }
            }
        }

        /** 设置页注入包：只有 shim + background（popup.html 里已带 <script> 引 shim/bg，这里兜底） */
        fun popup(ctx: Context): String = popupBundle ?: synchronized(this) {
            popupBundle ?: run {
                (read(ctx, "wt/shim.js") + "\n;\n" + read(ctx, "wt/background.js"))
                    .also { popupBundle = it }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // v0.4.2：去掉原生标题栏（黑色 WA译 0.4.1）——主题改 NoActionBar，
        // 原 ⋮ 菜单项（设置/字体放大/字体缩小/刷新/重新配对）挪到网页里聊天页顶部 ⚙
        webView = WtWebView(this)
        setContentView(webView)

        bridge = WtBridge(applicationContext)
        bridge.webView = webView
        // 网页 ⚙ 菜单 → 原生动作
        bridge.appActionHandler = { action ->
            runOnUiThread {
                when (action) {
                    "appSettings" -> startActivity(Intent(this, SettingsActivity::class.java))
                    "zoomIn" -> changeZoom(10)
                    "zoomOut" -> changeZoom(-10)
                    "reload" -> webView.reload()
                    "relink" -> reLink()
                }
            }
        }
        WtBridge.live.add(webView)
        setupWebView(webView, bridge)
        webView.loadUrl(WA_URL)

        // 保活：WA译 切后台（去 WhatsApp 输码/扫码）时进程不能被系统冻结
        KeepAliveService.start(this)
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1)
        }
    }

    private fun setupWebView(wv: WebView, br: WtBridge) {
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            userAgentString = DESKTOP_UA
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_DEFAULT
            // 通话铃声/远端音频自动播放不被"须用户手势"策略拦
            mediaPlaybackRequiresUserGesture = false
            // 恢复上次的字体缩放
            textZoom = getSharedPreferences("wt_prefs", MODE_PRIVATE).getInt("text_zoom", 100)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)
        wv.addJavascriptInterface(br, "WTNative")
        // 调试用：chrome://inspect / adb forward 可直连页面 JS（发布版可关）
        WebView.setWebContentsDebuggingEnabled(true)

        wv.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                // 网页通话/语音消息需要摄像头/麦克风：先确保运行时权限，再放行 getUserMedia。
                // （旧注释"WebView 无 WebRTC"不成立：现代 Chromium WebView 自带 WebRTC）
                runOnUiThread {
                    val need = mutableListOf<String>()
                    if (request.resources.any { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE } &&
                        checkSelfPermission(android.Manifest.permission.CAMERA) != android.content.pm.PackageManager.PERMISSION_GRANTED
                    ) need += android.Manifest.permission.CAMERA
                    if (request.resources.any { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE } &&
                        checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED
                    ) need += android.Manifest.permission.RECORD_AUDIO
                    if (need.isEmpty()) request.grant(request.resources)
                    else {
                        pendingWebPerm = request
                        requestPermissions(need.toTypedArray(), 42)
                    }
                }
            }

            override fun onShowFileChooser(
                view: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                params: WebChromeClient.FileChooserParams
            ): Boolean {
                // 上一次没回结果时必须先 onReceiveValue(null) 取消，否则 WA 认为选择器还开着，
                // 之后再点「照片和视频/音频/文档」就再也不触发本回调（症状=按钮点了没反应）
                fileChooserCb?.onReceiveValue(null)
                fileChooserCb = filePathCallback
                Log.i(TAG, "onShowFileChooser types=${params.acceptTypes.toList()} mode=${params.mode} capture=${params.isCaptureEnabled}")
                val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }
                val pick = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (types.size == 1) types[0] else "*/*"
                    if (types.isNotEmpty()) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                // 「相机」带 capture 属性，用系统相机；没有相机应用会抛异常，走下面的兜底
                val intent = if (params.isCaptureEnabled) Intent(MediaStore.ACTION_IMAGE_CAPTURE) else pick
                return try {
                    startActivityForResult(intent, REQ_FILE)
                    true
                } catch (e: Exception) {
                    Log.w(TAG, "file chooser 直开失败(${e.message})，改用选择器")
                    try {
                        startActivityForResult(Intent.createChooser(pick, "选择文件"), REQ_FILE)
                        true
                    } catch (e2: Exception) {
                        Log.w(TAG, "file chooser 彻底打不开: ${e2.message}")
                        fileChooserCb = null
                        filePathCallback.onReceiveValue(null)
                        false
                    }
                }
            }

            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
                // WA 页「轻触链接以打开WhatsApp」等用 window.open/target=_blank 开新窗口，
                // 不实现本回调会被 WebView 静默丢弃（症状=点击毫无反应）。
                // 用临时 WebView 捕获新窗口 URL，一律交系统 Intent（whatsapp://→WA，http→浏览器）。
                Log.i(TAG, "onCreateWindow gesture=$isUserGesture")
                val temp = WebView(view.context)
                temp.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                        dispatchExternal(r.url.toString())
                        return true
                    }
                }
                try {
                    (resultMsg.obj as WebView.WebViewTransport).webView = temp
                    resultMsg.sendToTarget()
                } catch (e: Exception) {
                    Log.w(TAG, "onCreateWindow 转交失败: ${e.message}")
                }
                return true
            }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                // 渲染进程被系统杀（低内存）→ 重建页面
                try { view?.destroy() } catch (_: Exception) {}
                if (view != null) WtBridge.live.remove(view)
                recreate()
                return true
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (url.startsWith("http://") || url.startsWith("https://")) return false
                dispatchExternal(url)
                return true
            }

            /**
             * 拦截 web.whatsapp.com 主文档：
             * 1) 剥掉 CSP 响应头（WA 的 script-src 要 nonce，我们注入的 inline shim 会被拦；
             *    自家壳内剥 CSP 只影响自身安全边界，可接受）；
             * 2) 在 <head> 后插一段 shim：给 getSupportedConstraints() 补 voiceActivity=true。
             *    WebView 的 mediaDevices 缺 voiceActivity（桌面 Chrome 有），WA Web 用它判
             *    "浏览器不支持通话"，通话按钮直接 disabled——补上后按钮可用。
             */
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url.toString()
                if (!request.isForMainFrame || !url.startsWith(WA_URL)) return null
                return try {
                    val conn = java.net.URL(url).openConnection() as javax.net.ssl.HttpsURLConnection
                    conn.connectTimeout = 15000
                    conn.readTimeout = 30000
                    conn.setRequestProperty("User-Agent", DESKTOP_UA)
                    conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8")
                    conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
                    // Meta 服务器校验 Sec-Fetch-*：缺了直接 400（实测）
                    conn.setRequestProperty("Sec-Fetch-Site", "none")
                    conn.setRequestProperty("Sec-Fetch-Mode", "navigate")
                    conn.setRequestProperty("Sec-Fetch-Dest", "document")
                    conn.setRequestProperty("Sec-Fetch-User", "?1")
                    conn.setRequestProperty("Upgrade-Insecure-Requests", "1")
                    CookieManager.getInstance().getCookie(url)?.let { conn.setRequestProperty("Cookie", it) }
                    conn.connect()
                    val code = conn.responseCode
                    if (code != 200) {
                        // 非 200 不硬透传（会让 WebView 显示错误页），交回原生网络栈重试
                        Log.w(TAG, "主文档拦截得到 HTTP $code，交回 WebView 直连")
                        try { conn.disconnect() } catch (_: Exception) {}
                        return null
                    }
                    conn.headerFields["Set-Cookie"]?.forEach { ck ->
                        CookieManager.getInstance().setCookie(url, ck) { }
                    }
                    // 关键：透传 COOP/COEP——WA 靠它们让页面 crossOriginIsolated，
                    // 页面才有 SharedArrayBuffer；WA 通话能力检测缺 SAB 直接禁用通话按钮。
                    // CSP 不透传（否则我们注入的 inline shim 会被 nonce 拦）。
                    val fwd = mutableMapOf<String, String>()
                    for (k in listOf("Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy",
                                     "Cross-Origin-Resource-Policy")) {
                        conn.headerFields[k]?.firstOrNull()?.let { fwd[k] = it }
                    }
                    val ins = conn.inputStream
                    // 读到 <head ...> 闭合为止（上限 256KB），在其后插 shim，保持 doctype 在最前防 quirks
                    val buf = java.io.ByteArrayOutputStream()
                    val chunk = ByteArray(8192)
                    var insertAt = -1
                    var n = ins.read(chunk)
                    while (n != -1) {
                        buf.write(chunk, 0, n)
                        if (insertAt < 0) {
                            val s = String(buf.toByteArray(), Charsets.ISO_8859_1)
                            val i = s.indexOf("<head", ignoreCase = true)
                            if (i >= 0) {
                                val c = s.indexOf('>', i)
                                if (c >= 0) insertAt = c + 1
                            }
                        }
                        if (insertAt >= 0 || buf.size() > 262144) break
                        n = ins.read(chunk)
                    }
                    val head = buf.toByteArray()
                    val pre = if (insertAt >= 0) head.copyOfRange(0, insertAt) else head
                    val post = if (insertAt >= 0) head.copyOfRange(insertAt, head.size) else ByteArray(0)
                    val shim = "<script>(function(){try{var md=navigator.mediaDevices;" +
                        "if(md&&!md.__wtCallShim){md.__wtCallShim=1;" +
                        "var o=md.getSupportedConstraints.bind(md);" +
                        "md.getSupportedConstraints=function(){var c=o();c.voiceActivity=true;return c};}}" +
                        "catch(e){}" +
                        // WA 通话检测要求 window.SharedArrayBuffer（WebView 无 COI，SAB 不存在）。
                        // 用 ArrayBuffer 冒充：实测本 WebView 的 Atomics 支持非共享视图、
                        // WebAssembly.Memory({shared:true}) 也能建，冒充可行
                        "try{if(typeof window.SharedArrayBuffer===\"undefined\")window.SharedArrayBuffer=window.ArrayBuffer}catch(e){}" +
                        // WebView 的 UA-CH 品牌露馅（Android WebView/mobile:true/fullVersionList 空），
                        // WA Web 用它判浏览器 → 伪装成桌面 Chrome（必须在 WA bundle 执行前）
                        "try{if(navigator.userAgentData&&navigator.userAgentData.brands&&" +
                        "navigator.userAgentData.brands.some(function(b){return /webview/i.test(b.brand)})){" +
                        "var brands=[{brand:'Chromium',version:'125'},{brand:'Google Chrome',version:'125'},{brand:'Not-A.Brand',version:'24'}];" +
                        "var fake={brands:brands,mobile:false,platform:'Windows'," +
                        "getHighEntropyValues:function(){return Promise.resolve({architecture:'x86',bitness:'64',model:''," +
                        "platformVersion:'15.0.0',uaFullVersion:'125.0.0.0'," +
                        "fullVersionList:[{brand:'Chromium',version:'125.0.0.0'},{brand:'Google Chrome',version:'125.0.0.0'}," +
                        "{brand:'Not-A.Brand',version:'24.0.0.0'}],brands:brands,mobile:false,platform:'Windows',ua:navigator.userAgent})}," +
                        "toJSON:function(){return{brands:brands,mobile:false,platform:'Windows'}}};" +
                        "Object.defineProperty(navigator,'userAgentData',{value:fake,configurable:true});}}" +
                        "catch(e){}})();</script>"
                    val body = java.io.SequenceInputStream(
                        java.util.Collections.enumeration(
                            listOf(
                                pre.inputStream(),
                                shim.byteInputStream(Charsets.UTF_8),
                                post.inputStream(),
                                ins
                            )
                        )
                    )
                    WebResourceResponse("text/html", "utf-8", 200, "OK", fwd, body)
                } catch (e: Exception) {
                    Log.w(TAG, "主文档拦截失败(${e.message})，交回 WebView 直连")
                    null
                }
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (!url.startsWith("https://web.whatsapp.com")) return
                // 排障用：页面可见性变化记进 logcat（TAG=WT），关联失败时
                // 可判断长连接期间页面是否被切后台/重载过
                view.evaluateJavascript(
                    "(function(){if(window.__wtVis)return;window.__wtVis=1;" +
                        "document.addEventListener('visibilitychange',function(){try{WTNative.wtLog('visibility='+document.visibilityState);}catch(e){}});})()"
                ) { null }
                view.evaluateJavascript("window.__wtInjected===true") { v ->
                    if (v != "true") {
                        view.evaluateJavascript(Assets.main(view.context)) {
                            view.evaluateJavascript(
                                "(function(){return JSON.stringify({chrome:typeof window.chrome,'fetch':typeof window.__wtFetchDone});})()"
                            ) { ok -> android.util.Log.i("WT", "注入后状态 $url -> $ok") }
                        }
                    } else {
                        android.util.Log.i("WT", "已注入过，跳过 $url")
                    }
                }
            }
        }
    }

    /** 非 http 深链/外链交系统处理（whatsapp://→WA；ActivityNotFound 只记日志不崩） */
    private fun dispatchExternal(url: String) {
        Log.i(TAG, "交系统: $url")
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
        } catch (e: Exception) {
            Log.w(TAG, "无应用可处理 $url: ${e.message}")
        }
    }

    // ---------------- 菜单 ----------------
    // v0.4.2：原生标题栏/⋮ 菜单已删除（主题 NoActionBar），
    // 菜单项改由网页里聊天页顶部 ⚙ 菜单触发 → WtBridge.appAction(name) → 这里处理。

    /** 整页文字缩放（textZoom）：WA Web 无窄屏字号设置，用 WebView 缩放近似“字体改大”。持久化。 */
    private fun changeZoom(delta: Int) {
        val prefs = getSharedPreferences("wt_prefs", MODE_PRIVATE)
        val cur = prefs.getInt("text_zoom", 100)
        val next = (cur + delta).coerceIn(80, 180)
        prefs.edit().putInt("text_zoom", next).apply()
        webView.settings.textZoom = next
        Toast.makeText(this, "文字缩放 $next%", Toast.LENGTH_SHORT).show()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE) {
            val cb = fileChooserCb
            fileChooserCb = null
            // parseResult 同时处理单选与 clipData 多选；取消时必须回 null，否则网页端一直等
            val uris = pickedUris(resultCode, data)
            Log.i(TAG, "onActivityResult req=$requestCode res=$resultCode cb=${cb != null} clip=${data?.clipData?.itemCount} uris=${uris?.size}")
            cb?.onReceiveValue(uris)
        }
    }

    /** 从选图器返回的 Intent 里取 URI：多选在 clipData，单选在 data；取消回 null（网页端据此复位） */
    private fun pickedUris(resultCode: Int, data: Intent?): Array<Uri>? {
        if (resultCode != RESULT_OK || data == null) return null
        val list = ArrayList<Uri>()
        data.clipData?.let { clip ->
            for (i in 0 until clip.itemCount) {
                val u = clip.getItemAt(i).uri
                if (u != null) list.add(u)
            }
        }
        data.data?.let { list.add(it) }
        return if (list.isEmpty()) null else list.toTypedArray()
    }

    override fun onRequestPermissionsResult(
        requestCode: Int, permissions: Array<out String>, grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 42) {
            val req = pendingWebPerm
            pendingWebPerm = null
            if (req != null) {
                val all = grantResults.isNotEmpty() &&
                    grantResults.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED }
                if (all) req.grant(req.resources) else req.deny()
            }
        }
    }

    /** 清 cookie + 站点数据 + IndexedDB（WA 登录密钥在 IndexedDB），回到扫码界面 */
    private fun reLink() {
        Toast.makeText(this, "已清除登录数据，正在重新加载…", Toast.LENGTH_SHORT).show()
        webView.stopLoading()
        WtBridge.live.remove(webView)
        webView.destroy()
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().removeSessionCookies(null)
        android.webkit.WebStorage.getInstance().deleteAllData()
        // IndexedDB 目录随 WebView 版本变化，两个候选路径都清一次
        val dataDir = filesDir.parentFile
        File(dataDir, "app_webkit/Default/IndexedDB").deleteRecursively()
        File(dataDir, "app_webkit/IndexedDB").deleteRecursively()
        recreate()
    }

    // ---------------- 生命周期/返回键 ----------------

    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    // 注意：故意不调用 webView.onPause()/pauseTimers()。
    // 配对流程（点深链跳 WhatsApp / 打开手机扫码）必然把本应用切后台，
    // 一旦暂停页面 JS，WhatsApp Web 的长连接心跳停摆 → 手机端的关联结果
    // 推不回来（实测症状：无法关联、扫码无效果）。页面必须全程活着。
    // 二期用前台服务把这一点做成持久保活。

    override fun onDestroy() {
        if (::webView.isInitialized) {
            WtBridge.live.remove(webView)
            webView.destroy()
        }
        if (isFinishing) KeepAliveService.stop(this)
        super.onDestroy()
    }
}
