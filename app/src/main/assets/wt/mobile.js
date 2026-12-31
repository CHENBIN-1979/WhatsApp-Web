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
        if (d2.querySelector(':scope > #side') || d2.querySelector(':scope > #main')) continue;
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
      if (last.main && !mainNow) {
        userUnlocked = false;
        unlockCompose();
        try { window.WTNative && WTNative.allowIme(false); } catch (x) {}
        try { window.WTNative && WTNative.hideKeyboard(); } catch (x) {}
      }
      if (mainNow && !last.main) { userUnlocked = false; lockCompose(); }
      // 锁期间 WA 若重渲染把属性改回来，继续压制（保持不可编辑，直到用户点输入框）
      if (lockedBox) {
        if (!lockedBox.isConnected) unlockCompose();
        else if (lockedBox.getAttribute('contenteditable') !== 'false') {
          try { lockedBox.setAttribute('contenteditable', 'false'); } catch (x) {}
        }
      }
      last.main = mainNow;
    } catch (e) { /* 页面切换瞬间选择器可能落空 */ }
  }

  // 键盘不弹且不闪：WA 打开会话会自动 focus 输入框。blur/hide 会和 WA 抢焦点 →
  // 真机连续闪烁（三连 blur、focusin 守卫都试过，越改越闪）。
  // 现改为：进会话瞬间把输入框临时设 contenteditable=false（约 1.5s），WA 的
  // 自动 focus 拿不到可编辑元素 → IME 不弹；用户真点输入框时立刻还原并放行 IME。
  var lockedBox = null, lockAt = 0, userUnlocked = false;
  function lockCompose() {
    if (userUnlocked || lockedBox) return;
    var m = document.querySelector('#main');
    if (!m) return;
    var box = m.querySelector('[contenteditable="true"]');
    if (!box) return;
    lockedBox = box; lockAt = Date.now();
    try { box.setAttribute('contenteditable', 'false'); } catch (x) {}
  }
  function unlockCompose() {
    if (!lockedBox) return;
    try { lockedBox.setAttribute('contenteditable', 'true'); } catch (x) {}
    lockedBox = null; lockAt = 0;
  }

  // 轮询 600ms 太慢：WA 的自动 focus 在 #main 渲染后立刻发生，键盘先弹了我们才锁。
  // MutationObserver 是微任务，比 React 的被动 effect 早，来得及在 focus 前把
  // contenteditable 置 false。
  try {
    new MutationObserver(function () {
      if (!lockedBox && !userUnlocked && document.querySelector('#main')) lockCompose();
    }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (x) {}

  function isMainInput(el) {
    return !!(el && el.closest && el.closest('#main') &&
      el.closest('[contenteditable], [role="textbox"], input, textarea'));
  }
  ['pointerdown', 'touchstart'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      if (isMainInput(e.target)) {
        userUnlocked = true;
        unlockCompose();
        try { window.WTNative && WTNative.allowIme(true); } catch (x) {}
      }
    }, true);
  });

  setInterval(poll, 600);
  poll();
})();
