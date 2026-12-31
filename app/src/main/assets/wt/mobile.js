/* ===== WA译 手机版布局驱动 =====
 * 1) viewport 管理：未登录(QR 落地页)保持 width=1024 缩放；登录后切设备宽度单栏。
 *    轮询写回（只在值变化时写），顺带纠正 WA 对 viewport 的改写，且不会自激。
 * 2) 已登录时给 <html> 挂 wtm 类激活 mobile.css。
 * 3) 会话打开时往 #main 的 header 首位插「‹」返回按钮，点击派发 Esc 关闭会话
 *    （Esc 关会话是实测 WA Web 原生行为）。
 * 4) drawer-right / drawer-fullscreen 有内容时加 wtm-fs 铺满整屏。
 */
(function () {
  if (window.__wtmBoot) return;
  window.__wtmBoot = true;
  var WIDE = 'width=1024';
  var NARROW = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no';

  function setVP(v) {
    var m = document.querySelector('meta[name="viewport"]');
    if (!m) {
      m = document.createElement('meta');
      m.setAttribute('name', 'viewport');
      (document.head || document.documentElement).appendChild(m);
    }
    if (m.getAttribute('content') !== v) m.setAttribute('content', v);
  }

  function closeChat() {
    ['keydown', 'keyup'].forEach(function (t) {
      document.dispatchEvent(new KeyboardEvent(t, {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true
      }));
    });
  }

  var last = {};
  function poll() {
    try {
      var logged = !!document.querySelector('#side');
      if (last.logged !== logged) {
        last.logged = logged;
        document.documentElement.classList.toggle('wtm', logged);
      }
      setVP(logged ? NARROW : WIDE);

      var main = document.querySelector('#main');
      var hdr = main ? main.querySelector('header') : null;
      if (hdr && !document.getElementById('wtm-backbtn')) {
        var b = document.createElement('div');
        b.id = 'wtm-backbtn';
        b.textContent = '\u2039';
        b.title = '返回聊天列表';
        b.addEventListener('click', function (e) { e.stopPropagation(); closeChat(); }, true);
        hdr.insertBefore(b, hdr.firstChild);
      }

      ['drawer-right', 'drawer-fullscreen'].forEach(function (t) {
        var d = document.querySelector('[data-testid="' + t + '"]');
        if (!d) return;
        // 空抽屉的容器 span 也有尺寸（960x1501），不能按尺寸判；按真实内容判，
        // 否则误加 wtm-fs 会变成盖全屏的透明层，把所有点击都吃掉。
        var open = !!d.querySelector('svg,button,img,input,[role="dialog"],[role="button"]') ||
          ((d.textContent || '').trim().length > 0);
        if (d.classList.contains('wtm-fs') !== open) d.classList.toggle('wtm-fs', open);
      });

      // 标签页面板（动态/通话/频道/社群/设置）：.two 下非列表/非对话/非抽屉的 div，
      // 有内容时整屏化（桌面它挂 rail 右侧固定宽，单栏下右侧被裁）
      var panels = document.querySelectorAll('.two > div');
      for (var i = 0; i < panels.length; i++) {
        var d2 = panels[i];
        var ti = d2.getAttribute('data-testid');
        if (ti === 'drawer-fullscreen' || ti === 'drawer-right') continue;
        if (d2.querySelector('#side') || d2.querySelector('#main')) continue;
        var open2 = !!d2.querySelector('svg,button,img,input,[role="dialog"],[role="button"]') ||
          ((d2.textContent || '').trim().length > 0);
        if (d2.classList.contains('wtm-panel') !== open2) d2.classList.toggle('wtm-panel', open2);
        var mid = d2.querySelector('[data-testid="drawer-middle"]');
        if (mid) {
          // 空态 viewer 也有图标/文字（"分享动态"空状态），只有真打开某条状态才会挂 img/video；
          // 按文字/图标判会误判 → 空态全屏盖住列表
          var midOpen = !!mid.querySelector('img,video,[data-testid="media-canvas"]');
          if (mid.classList.contains('wtm-mid') !== midOpen) mid.classList.toggle('wtm-mid', midOpen);
        }
      }

      var mainNow = !!main;
      last.main = mainNow;
    } catch (e) { /* 页面切换瞬间选择器可能落空 */ }
  }

  // 进会话 WA 会自动 focus 输入框弹键盘。上一版三连 setTimeout blur 真机闪烁
  // （WA 反复重聚焦）。改成 focusin 守卫：只有"用户没主动点过输入框"的自动聚焦才收，
  // 用户真点了就放行——一次到位，不闪。
  var lastUserTap = 0;
  function isMainInput(el) {
    return !!(el && el.closest && el.closest('#main') &&
      (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'));
  }
  ['pointerdown', 'touchstart'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      if (isMainInput(e.target)) lastUserTap = Date.now();
    }, true);
  });
  document.addEventListener('focusin', function (e) {
    if (!isMainInput(e.target)) return;
    if (Date.now() - lastUserTap < 800) return; // 用户主动点击，保留键盘
    var t = e.target;
    setTimeout(function () {
      if (document.activeElement === t) {
        try { t.blur(); } catch (x) {}
        try { window.WTNative && WTNative.hideKeyboard(); } catch (x) {}
      }
    }, 0);
  }, true);

  setInterval(poll, 600);
  poll();
})();
