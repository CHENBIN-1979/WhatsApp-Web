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
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject
import java.io.File

/**
 * 主界面 = 全屏 WebView 加载 WhatsApp Web（桌面 UA），
 * 页面加载完成后注入 shim + background + content.css + content.js（"插件"）。
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var bridge: WtBridge

    companion object {
        const val TAG = "WT"
        const val WA_URL = "https://web.whatsapp.com/"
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
                // WhatsApp Web 无手机 viewport meta，WebView 按 CSS 原宽排版被裁；
                // 强制 width=1024 让 WebView 把整个桌面布局缩放到屏宽（可双指放大）。
                // WA 若改写 viewport，MutationObserver 纠正回来。
                sb.append("(function(){var W='width=1024';function fit(){var m=document.querySelector('meta[name=\"viewport\"]');")
                  .append("if(!m){m=document.createElement('meta');m.setAttribute('name','viewport');(document.head||document.documentElement).appendChild(m);}")
                  .append("if(m.getAttribute('content')!==W)m.setAttribute('content',W);}")
                  .append("fit();try{new MutationObserver(fit).observe(document.documentElement,{subtree:true,childList:true,attributeFilter:['content']});}catch(e){}})();\n")
                sb.append(read(ctx, "wt/shim.js")).append("\n;\n")
                sb.append(read(ctx, "wt/background.js")).append("\n;\n")
                val css = read(ctx, "wt/content.css")
                sb.append("(function(){var s=document.createElement('style');s.textContent=")
                  .append(JSONObject.quote(css))
                  .append(";(document.head||document.documentElement).appendChild(s);})();\n")
                sb.append(read(ctx, "wt/content.js"))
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
        title = "WA译 " + BuildConfig.APP_VERSION
        webView = WebView(this)
        setContentView(webView)

        bridge = WtBridge(applicationContext)
        bridge.webView = webView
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
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)
        wv.addJavascriptInterface(br, "WTNative")
        // 调试用：chrome://inspect / adb forward 可直连页面 JS（发布版可关）
        WebView.setWebContentsDebuggingEnabled(true)

        wv.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                // 本壳不打语音/视频电话（WebView 无 WebRTC），直接拒摄像头/麦克风授权
                request.deny()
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

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add("设置")
        menu.add("刷新")
        menu.add("重新配对")
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.title.toString()) {
            "设置" -> startActivity(Intent(this, SettingsActivity::class.java))
            "刷新" -> {
                // 强刷整页：WA SPA 内部状态保留，注入守卫会随页面重载自动重来
                webView.reload()
            }
            "重新配对" -> reLink()
            else -> return super.onOptionsItemSelected(item)
        }
        return true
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
