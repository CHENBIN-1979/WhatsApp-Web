package id.co.wawebtranslate

import android.app.Activity
import android.os.Bundle
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * 设置页 = 直接复用扩展的 popup.html（配置列表/词典/例句/日志导出全套 UI）。
 * popup.html 内已前置 <script> 引 shim.js + background.js，
 * 其 chrome.runtime.sendMessage 由本页 background 实例应答，
 * storage 与主页面共享同一份 SharedPreferences，改完即全局生效（onChanged 广播）。
 */
class SettingsActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var bridge: WtBridge

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "WA译 设置"
        webView = WebView(this)
        setContentView(webView)

        bridge = WtBridge(applicationContext)
        bridge.webView = webView
        WtBridge.live.add(webView)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
        }
        webView.addJavascriptInterface(bridge, "WTNative")
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String) {
                // popup.html 的 <script> 已带 shim+bg；此处兜底再注入一次（shim 有幂等守卫）
                if (url.startsWith("file:///android_asset/popup/")) {
                    view.evaluateJavascript(MainActivity.Assets.popup(view.context), null)
                }
            }
        }
        webView.loadUrl("file:///android_asset/popup/popup.html")
    }

    override fun onDestroy() {
        if (::webView.isInitialized) {
            WtBridge.live.remove(webView)
            webView.destroy()
        }
        super.onDestroy()
    }
}
