package id.co.wawebtranslate

import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * JS ↔ 原生桥（注册名 WTNative，注入到每个 WebView）。
 * 为页面里的 shim.js 提供三样东西：
 *  1. chrome.storage.local 后端 → SharedPreferences（主页面与设置页共享同一份）
 *  2. 跨域 fetch → HttpURLConnection（绕开 web.whatsapp.com 页面对 API 域的 CORS 限制）
 *  3. 日志通道
 * background.js / content.js / popup.js 原样运行，不感知自己不在扩展里。
 */
class WtBridge(private val app: Context) {

    companion object {
        const val TAG = "WT"
        /** 所有活着的 WebView（storage.onChanged 要广播给每个上下文，模拟扩展多上下文行为） */
        val live: MutableList<WebView> = Collections.synchronizedList(mutableListOf())
        val executor = Executors.newCachedThreadPool()
        val mainHandler = Handler(Looper.getMainLooper())

        fun dispatchChanged(diff: JSONObject) {
            val js = "window.__wtStorageChanged && __wtStorageChanged(${JSONObject.quote(diff.toString())})"
            synchronized(live) {
                for (w in live) {
                    try { w.evaluateJavascript(js, null) } catch (_: Exception) {}
                }
            }
        }
    }

    /** fetch 结果要回调到发起它的那个 WebView */
    @Volatile var webView: WebView? = null

    /** 网页 ⚙ 菜单触发的原生动作（appSettings/zoomIn/zoomOut/reload/relink） */
    @Volatile var appActionHandler: ((String) -> Unit)? = null

    @JavascriptInterface
    fun appAction(name: String) {
        val h = appActionHandler ?: return
        try { h(name) } catch (_: Exception) {}
    }

    /** mobile.js 进会话失焦后调用：JS blur() 不会自动收起软键盘，需原生 hideSoftInput */
    @JavascriptInterface
    fun hideKeyboard() {
        val wv = webView ?: return
        wv.post {
            val imm = app.getSystemService(Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager
            imm.hideSoftInputFromWindow(wv.windowToken, 0)
        }
    }

    /**
     * IME 放行开关：WtWebView 默认拒绝 onCreateInputConnection（WA 打开会话自动
     * focus 时键盘不弹、也不和 WA 抢焦点 → 不闪烁）。用户真点输入框时 JS 调
     * allowIme(true)，放行并立刻把键盘请出来；离开会话时 allowIme(false) 复位。
     */
    @JavascriptInterface
    fun allowIme(on: Boolean) {
        val wv = webView ?: return
        (wv as? WtWebView)?.imeAllowed = on
        if (on) wv.post {
            val imm = app.getSystemService(Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager
            imm.restartInput(wv)
            imm.showSoftInput(wv, 0)
        }
    }

    private val prefs: SharedPreferences =
        app.getSharedPreferences("wt_storage", Context.MODE_PRIVATE)
    private val inflight = ConcurrentHashMap<Int, HttpURLConnection>()

    // ---------------- storage ----------------

    private fun keyList(keysJson: String?): List<String>? {
        if (keysJson == null || keysJson == "null") return null
        return try {
            val a = JSONArray(keysJson)
            (0 until a.length()).map { a.getString(it) }
        } catch (_: Exception) { null }
    }

    private fun decode(raw: String): Any =
        try { JSONObject(raw) } catch (_: Exception) {
            try { JSONArray(raw) } catch (_: Exception) { raw }
        }

    /** keysJson = JSON 数组 或 "null"（全取）；返回 {key: value} 的 JSON（value 保持原 JSON 形态） */
    @JavascriptInterface
    fun storageGet(keysJson: String?): String {
        val out = JSONObject()
        val all = prefs.all
        val keys = keyList(keysJson) ?: all.keys.toList()
        for (k in keys) {
            val raw = all[k] as? String ?: continue
            out.put(k, decode(raw))
        }
        return out.toString()
    }

    @JavascriptInterface
    fun storageSet(itemsJson: String) {
        val obj = JSONObject(itemsJson)
        val ed = prefs.edit()
        val diff = JSONObject()
        for (k in obj.keys()) {
            val newVal = obj.get(k)
            val oldRaw = prefs.getString(k, null)
            val d = JSONObject()
            d.put("oldValue", if (oldRaw != null) decode(oldRaw) else JSONObject.NULL)
            d.put("newValue", newVal)
            diff.put(k, d)
            ed.putString(k, newVal.toString())
        }
        ed.apply()
        if (diff.length() > 0) mainHandler.post { dispatchChanged(diff) }
    }

    @JavascriptInterface
    fun storageRemove(keysJson: String?) {
        val all = prefs.all
        val keys = keyList(keysJson) ?: all.keys.toList()
        val ed = prefs.edit()
        val diff = JSONObject()
        for (k in keys) {
            if (!all.containsKey(k)) continue
            val d = JSONObject()
            d.put("oldValue", decode(all[k] as String))
            d.put("newValue", JSONObject.NULL)
            diff.put(k, d)
            ed.remove(k)
        }
        ed.apply()
        if (diff.length() > 0) mainHandler.post { dispatchChanged(diff) }
    }

    // ---------------- fetch ----------------

    /** reqJson = {url, method, headers:{...}, body:string|null}；结果经 __wtFetchDone(id, json) 回页面 */
    @JavascriptInterface
    fun wtFetch(id: Int, reqJson: String) {
        Log.i(TAG, "wtFetch#$id 收到 ${try { JSONObject(reqJson).optString("url").take(120) } catch (_: Exception) { "" }}")
        executor.execute {
            val result = JSONObject()
            var conn: HttpURLConnection? = null
            try {
                val req = JSONObject(reqJson)
                val c = URL(req.getString("url")).openConnection() as HttpURLConnection
                conn = c
                c.requestMethod = req.optString("method", "GET")
                c.connectTimeout = 20000
                c.readTimeout = 120000
                c.instanceFollowRedirects = true
                // 防御：部分简易 OpenAI 兼容代理（如 tcy-mt 的 BaseHTTP 壳）回包无
                // Content-Length/chunked，keep-alive 下 HttpURLConnection 会死等 EOF。
                // 强制短连接后按"读到连接关闭"取 body，兼容性最好。
                c.setRequestProperty("Connection", "close")
                val headers = req.optJSONObject("headers")
                if (headers != null) for (k in headers.keys()) {
                    c.setRequestProperty(k, headers.getString(k))
                }
                if (req.has("body") && !req.isNull("body")) {
                    c.doOutput = true
                    c.outputStream.use { it.write(req.getString("body").toByteArray(Charsets.UTF_8)) }
                }
                val status = c.responseCode
                val stream = if (status in 200..299) c.inputStream else (c.errorStream ?: c.inputStream)
                // 响应体硬上限 8MB：桥只服务 API/翻译类小响应；WA 后台会 fetch 大媒体，
                // 全量读进字符串再 evaluateJavascript 会直接 OOM（实测 135MB 崩进程）
                val MAX_BYTES = 8 * 1024 * 1024
                val body = stream?.use { s ->
                    val r = s.bufferedReader(Charsets.UTF_8)
                    val sb = StringBuilder()
                    val cbuf = CharArray(8192)
                    var total = 0
                    var n = r.read(cbuf)
                    while (n != -1) {
                        total += n
                        if (total > MAX_BYTES) {
                            throw java.io.IOException("response exceeds 8MB cap")
                        }
                        sb.append(cbuf, 0, n)
                        n = r.read(cbuf)
                    }
                    sb.toString()
                } ?: ""
                result.put("ok", status in 200..299)
                result.put("status", status)
                result.put("body", body)
            } catch (e: Exception) {
                Log.w(TAG, "wtFetch#$id 失败: ${reqJson.take(160)} -> ${e.javaClass.simpleName}: ${e.message}")
                result.put("ok", false)
                result.put("status", 0)
                result.put("error", e.javaClass.simpleName + ": " + (e.message ?: ""))
            } finally {
                inflight.remove(id)
                try { conn?.disconnect() } catch (_: Exception) {}
            }
            val payload = try {
                JSONObject.quote(result.toString())
            } catch (t: Throwable) {
                Log.w(TAG, "wtFetch#$id 结果序列化失败(${t.javaClass.simpleName})")
                null
            }
            if (payload != null) mainHandler.post {
                val wv = webView
                if (wv != null) {
                    try {
                        wv.evaluateJavascript("window.__wtFetchDone && __wtFetchDone($id, $payload)", null)
                    } catch (t: Throwable) {
                        Log.w(TAG, "wtFetch#$id 回投失败(${t.javaClass.simpleName})")
                    }
                }
            }
        }
    }

    @JavascriptInterface
    fun wtFetchCancel(id: Int) {
        try { inflight.remove(id)?.disconnect() } catch (_: Exception) {}
    }

    // ---------------- log ----------------

    @JavascriptInterface
    fun wtLog(msg: String) {
        Log.i(TAG, msg)
    }
}
