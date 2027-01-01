# WhatsApp-Web（wa-webview-translate）

把 **WhatsApp 网页版**装进一个 Android 壳里：系统 WebView 加载 web.whatsapp.com，注入一段 JS 做
**中文 ↔ 印尼语**翻译，并把桌面版界面改造成接近原版 App 的手机单栏布局。

**不用无障碍服务、不用悬浮窗权限**（只申请 INTERNET 等常规权限）——银行 App 的保护机制检测不到它。

> 应用名 `WhatsApp-Web`，图标蓝底「中印」。

## 功能（当前 v0.5.1）

- **翻译**：点对方消息 → 绿色译文行（带「译 v1.1.28」水印）；输入框右侧悬浮「译」按钮（44px，可拖动，
  位置会记住）→ 中文/印尼语互译、再点还原。引擎用任意 OpenAI 兼容端点（设置页里填，本机 tcy-mt 实测 ~500ms/条）。
- **手机单栏布局**：底部 4 个带字标签「聊天 / 更新 / 社群 / 通话」（激活有浅绿胶囊）、右下角绿色「新聊天」FAB、
  聊天页全屏（隐藏底栏）、进会话不弹键盘也不闪烁。
- **对齐原版 App 的细节**：聊天页返回键 = Material `←`；聊天页头部搜索按钮已隐藏、摄像机图标贴近右侧 `⋮`；
  `⋮` 菜单末尾注入「⚙ 设置」；社群页补了 `⋮`；「更新」页头部加「频道」入口。
- **聊天页顶部 ⚙ 菜单**：设置（应用设置）、字体放大 / 字体缩小、刷新、重新配对。
- **网页通话**：通过给页面注入 shim（`SharedArrayBuffer` / `window.userAgentData` 伪装、`voiceActivity`）
  解禁 WhatsApp Web 的语音/视频通话按钮。
- **图片自适应**：单图/相册按屏宽等比缩放（相册用 `zoom`，解决右侧被裁）。
- **保活**：前台服务（`KeepAliveService`, specialUse）避免切后台时进程被系统冻结。
- **设置页**：复用 Chrome 扩展的 `popup.html`（API 地址/Key、词典、日志等）。

## 架构

```
MainActivity            全屏 WebView（桌面 UA）→ web.whatsapp.com
  ├─ shouldInterceptRequest 拦主文档 → 注入 <script> shim（SAB/UA-CH/voiceActivity）
  └─ onPageFinished 依次注入 wt/mobile.css → wt/mobile.js → wt/shim.js →
     wt/background.js → wt/content.css → wt/content.js
WtBridge (WTNative)     JS↔原生桥
  ├─ chrome.storage.local → SharedPreferences（主页面/设置页共享，onChanged 广播）
  ├─ 跨域 fetch → HttpURLConnection（绕 CORS；强制 Connection:close）
  ├─ hideKeyboard / allowIme（输入法开关）/ appAction（⚙ 菜单动作）/ wtLog
WtWebView               默认拒绝 onCreateInputConnection（防 WA 自动聚焦弹键盘）
KeepAliveService        前台服务保活
SettingsActivity        复用 popup.html
```

关键静态资源（`app/src/main/assets/wt/`）：

| 文件 | 作用 |
|---|---|
| `shim.js` | 把扩展的 `chrome.*` 桥到 `WTNative`（storage / fetch / logging） |
| `background.js` / `content.js` / `content.css` | 翻译扩展本体（点击翻译、译文行、输入框译按钮） |
| `mobile.css` / `mobile.js` | 手机单栏布局 + 对齐原版的全部 UI 改造 / 注入逻辑 |

## 构建 / 安装

```bash
./build.sh                                    # 需 ANDROID_HOME、gradle 8.10.2、JDK17
# 产物：WhatsApp-Web-v<版本>-debug.apk（及最新副本 WhatsApp-Web-debug.apk）
adb install -r WhatsApp-Web-v0.5.1-debug.apk   # debug 签名，可直接装
```

- minSdk 29 / compileSdk 35 / AGP 8.7.0 / Kotlin 1.9.24
- 零第三方依赖：纯 `android.jar`（`org.json` + `android.webkit`），`android.useAndroidX=false`

## 已知限制

- Debug 签名（未做 release 签名）
- 没有推送通知：进程被杀后收不到消息（前台服务只是降低概率）
- 网页通话按钮已解禁，能否真正接通依赖设备 WebView 的 WebRTC 支持
- 登录态在 WebView 的 IndexedDB 里；「重新配对」会清空并回到扫码界面

## 版本

v0.5.1（2027-01-01）— 当前。历史：v0.1.x 建壳翻译 → v0.2 保活 → v0.3 单栏布局 →
v0.4 向原版对齐（底部 4 标签 / FAB / ⚙ 菜单 / 去标题栏）→ v0.4.5+ 图片自适应 / 相册 zoom /
v0.4.8-0.5.1 聊天页头部对齐（去搜索、摄像机靠右）。

## 开发调试

- 真机/模拟器（redroid）：`adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`，
  用 puppeteer-core 连 `ws://127.0.0.1:9222/devtools/browser` 可直接操作页面 DOM / 截图。
- 模拟器按 411 CSS 宽验收更接近手机：`Emulation.setDeviceMetricsOverride({width:411,height:820})`
