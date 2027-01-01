package id.co.wawebtranslate

import android.content.Context
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.WebView

/**
 * WebView 子类：默认不创建输入连接（onCreateInputConnection 返回 null）。
 * WA 打开会话时自动 focus 输入框，Chromium 会向 IME 申请输入连接 → 我们拒绝 →
 * 软键盘不弹。因为不 blur、不 hide，WA 的 DOM focus 保持原样，不会出现
 * "focus → blur → 再 focus" 的闪烁循环。
 * 用户真点输入框时，JS 调 WTNative.allowIme(true) 放行并主动 showSoftInput。
 */
class WtWebView(context: Context) : WebView(context) {

    @Volatile
    var imeAllowed: Boolean = false

    init {
        // 底色调成聊天底色：录音卡片高度突变时 WebView 要重排，默认白底会闪一下白屏
        setBackgroundColor(0xFFF5F1EB.toInt())
    }

    override fun onCreateInputConnection(outAttrs: EditorInfo?): InputConnection? {
        android.util.Log.i("WT", "onCreateInputConnection imeAllowed=$imeAllowed")
        if (!imeAllowed) return null
        return super.onCreateInputConnection(outAttrs)
    }

    override fun onCheckIsTextEditor(): Boolean {
        if (!imeAllowed) return false
        return super.onCheckIsTextEditor()
    }
}
