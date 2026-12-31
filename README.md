# WA译（wa-webview-translate）

WhatsApp 网页版翻译壳 APK。**不用无障碍服务、不用悬浮窗权限**，银行 App 的保护机制检测不到它。

## 为什么做这个

手机版原生翻译 APK（wa-translate-android，v0.4.4）靠 AccessibilityService + 悬浮窗工作，
与银行 App（检测无障碍/overlay/输入法注入）冲突。本项目改走"自带浏览器壳"路线：
系统 WebView 加载 web.whatsapp.com，把 Chrome 扩展 whatsapp-translate-extension 的
JS 原样注入页面运行——注入只发生在我们自己的进程内，对系统零申请。

## 架构

```
MainActivity  全屏 WebView（桌面 UA）→ web.whatsapp.com
  └─ onPageFinished 注入: wt/shim.js + wt/background.js + wt/content.css(→<style>) + wt/content.js
SettingsActivity  直接复用扩展 popup.html（完整配置列表/词典/例句/日志 UI）
WtBridge (WTNative)  JS↔原生桥：
  ├─ chrome.storage.local  → SharedPreferences（主页面/设置页共享，onChanged 跨页广播）
  ├─ 跨域 fetch → HttpURLConnection（绕 CORS；强制 Connection:close，
  │   兼容无 Content-Length 的简易代理如 tcy-mt mt_proxy 壳）
  └─ wtLog → logcat TAG=WT
```

- 翻译引擎：任意 OpenAI 兼容端点（设置页填）。本地 tcy-mt（8093）实测 580ms/条。
- 登录：首启显示 WhatsApp Web 二维码，手机 WA「已连接的设备」扫码；
  会话存 IndexedDB，菜单「重新配对」清空回二维码。
- 零第三方依赖：纯 android.jar（Kotlin + org.json + android.webkit），gradle 8.10.2 / AGP 8.7.0。

## 构建 / 安装

```bash
./build.sh            # 产物 wa-webview-translate-debug.apk（debug 签名直装）
adb install -r wa-webview-translate-debug.apk
```

minSdk 29。扩展 JS 更新时从 ../whatsapp-translate-extension/ 重新 cp 四个文件
（background.js content.js content.css popup/popup.html popup/popup.js），popup.html 需在
popup.js 前保留两行 `<script src="../wt/shim.js">` / `../wt/background.js`。

## 模拟器验证配方（redroid）

```bash
REDROID_NAME=redroid-wa bash ~/.hermes/profiles/code/skills/android-debugging-emulator-setup/scripts/start-redroid.sh
adb -s localhost:5555 install -r wa-webview-translate-debug.apk
# CDP 直驱页面 JS（WebView.setWebContentsDebuggingEnabled 已开）：
PID=$(adb -s localhost:5555 shell pidof id.co.wawebtranslate | tr -d '\r')
adb -s localhost:5555 forward tcp:9222 localabstract:webview_devtools_remote_$PID
# puppeteer-core 连 ws://127.0.0.1:9222/devtools/browser，可 evaluate chrome.* 全链路
# 容器访问宿主机用 172.17.0.1；am start 非导出 Activity 要 docker exec redroid-wa am start
```

## 一期已验证（2026-12-31，redroid Android 14）

- WhatsApp Web 桌面版加载 + 二维码正常（桌面 UA 是关键）
- 注入后 `chrome`/`__wtFetchDone` 就位；backping 应答
- 印尼→中真翻译（tcy-mt）："apa kabar hari ini"→"今天怎么样？" 580ms；缓存命中
- 设置页 = 扩展 popup 全套 UI，storage 跨页共享，onChanged 实时同步（字号 15→22px）

## 二期（未做）

- 前台服务 + 未读轮询本地通知 + 1×1 隐形窗保活（参考 Leoo0x1/whatsapp-push）
- release 签名 + 关调试（setWebContentsDebuggingEnabled）
- 已知限制：语音/视频通话不可用（WebView 无 WebRTC，官方 WA 留着打电话）；
  进程被杀收不到消息（二期保活缓解）；手机 14 天不活跃需重扫码
