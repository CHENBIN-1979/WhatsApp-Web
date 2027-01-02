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
        b.title = '返回聊天列表';
        // 原版 WhatsApp 的返回键是 Material arrow_back（←），不是 ‹ 字符
        b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>';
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
      syncLock();
      try { enhanceChrome(); } catch (x) {}
      try { enhanceMenu(); } catch (x) {}
      try { ensureCommunityMenuBtn(); } catch (x) {}
      try { fitMedia(); } catch (x) {}
      // 相机：轮询也补一次（enhanceCamera 原先只在 MutationObserver 里调，第二次打开时
      // 弹窗稳定后再没有 mutation → 快门标记/按钮补不上去）
      try { enhanceCamera(); } catch (x) {}
      try { clampOverlays(); } catch (x) {}
      last.main = mainNow;
    } catch (e) { /* 页面切换瞬间选择器可能落空 */ }
  }

  // ---- 输入框锁（v0.3.5）：防 WA 自动聚焦弹键盘 ----
  // v0.3.4 只锁了 #main 里 compose 的 contenteditable（进会话不弹键盘）。
  // 但「新聊天」页的 <input data-testid="inputarea"> 也被 WA 自动聚焦 → 键盘弹出；
  // 且离开该页后键盘不收起。现泛化：
  //   1) 任何 .two 内的可编辑元素（contenteditable / input / textarea）在页面出现瞬间锁死：
  //      contenteditable→false，input→readOnly=true（实测 readOnly 聚焦不弹 IME）
  //   2) 用户 pointerdown/touchstart 点到输入框→解锁 + allowIme(true)（键盘正常弹出可打字）
  //   3) 页面切换（列表↔会话↔面板）→ 复位 userUnlocked、解锁、收键盘、再对新页加锁
  // 猜不到 WA 什么时候 focus，所以 MutationObserver（微任务，比 React passive effect 早）
  // + 600ms poll 双保险，全程不 blur（blur 会与 WA 抢焦点 → 真机连续闪烁）。
  var lockedEls = []; // [{el, kind:'ce'|'input'}]
  var userUnlocked = false;
  var viewKey = '';

  function viewKeyNow() {
    if (document.querySelector('#main')) return 'main';
    if (document.querySelector('.two > div.wtm-panel')) return 'panel';
    if (document.querySelector('.two [data-testid="inputarea"]')) return 'panel';
    return 'list';
  }

  function lockEditables() {
    if (userUnlocked) return 0;
    var n = 0;
    // 扫描范围必须是 #app 而不是 .two：「发送联系人」等浮层是 WA 挂在 #app 下的 portal，
    // 不在 .two 里，漏锁就会被 WA 的自动 focus 弹出键盘（用户实测）。
    var c = document.querySelectorAll('#app input, #app textarea, #app [contenteditable]');
    for (var i = 0; i < c.length; i++) {
      var el = c[i];
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        var ty = (el.getAttribute('type') || 'text').toLowerCase();
        if (el.tagName === 'INPUT' && ty !== 'text' && ty !== 'search' && ty !== 'tel') continue;
        if (el.readOnly) continue;
        try { el.readOnly = true; } catch (x) { continue; }
        lockedEls.push({ el: el, kind: 'input' });
        n++;
      } else {
        if (el.getAttribute('contenteditable') !== 'true') continue;
        try { el.setAttribute('contenteditable', 'false'); } catch (x) { continue; }
        lockedEls.push({ el: el, kind: 'ce' });
        n++;
      }
    }
    return n;
  }
  function enforceLocks() {
    for (var i = lockedEls.length - 1; i >= 0; i--) {
      var o = lockedEls[i], el = o.el;
      if (!el.isConnected) { lockedEls.splice(i, 1); continue; }
      try {
        if (o.kind === 'ce') {
          if (el.getAttribute('contenteditable') !== 'false') el.setAttribute('contenteditable', 'false');
        } else if (!el.readOnly) el.readOnly = true;
      } catch (x) {}
    }
  }
  function unlockEditables() {
    for (var i = 0; i < lockedEls.length; i++) {
      var o = lockedEls[i], el = o.el;
      try {
        if (o.kind === 'ce') el.setAttribute('contenteditable', 'true');
        else el.readOnly = false;
      } catch (x) {}
    }
    lockedEls = [];
  }
  function hideImeIfLockedFocused() {
    try {
      var ae = document.activeElement;
      if (!ae) return;
      for (var i = 0; i < lockedEls.length; i++) {
        if (lockedEls[i].el === ae) {
          try { window.WTNative && WTNative.hideKeyboard(); } catch (x) {}
          return;
        }
      }
    } catch (x) {}
  }
  function syncLock() {
    var k = viewKeyNow();
    var newly = 0;
    if (k !== viewKey) {
      viewKey = k;
      userUnlocked = false;
      unlockEditables();
      try { window.WTNative && WTNative.allowIme(false); } catch (x) {}
      try { window.WTNative && WTNative.hideKeyboard(); } catch (x) {}
      newly = lockEditables();
    } else {
      enforceLocks();
      newly = lockEditables();
    }
    if (newly > 0) {
      // 锁定发生得比 WA 的 focus 晚（键盘已经弹出来）→ 收一次键盘；延迟再兜一次
      hideImeIfLockedFocused();
      setTimeout(hideImeIfLockedFocused, 250);
    }
  }

  // v0.5.1：让摄像机图标贴近右侧 ⋮（原版排版）——
  // 菜单外层 div 有 margin-left:8px、摄像机按钮有 padding-right:12px → 视觉间距 36px（原版~15）
  function tightenHeaderRight() {
    var h = document.querySelector('#main header');
    if (!h) return;
    var mnu = h.querySelector('button[aria-label="菜单"]');
    if (!mnu) return;
    var row = mnu.parentElement;
    while (row && row !== h && row.querySelectorAll('button').length < 2) row = row.parentElement;
    if (!row || row === h) return;
    var node = mnu;
    while (node && node !== row) {
      if (node.style.marginLeft !== '0px') node.style.marginLeft = '0px';
      node = node.parentElement;
    }
    var bs = row.querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) {
      if (bs[i] === mnu) continue;
      if (bs[i].style.paddingRight !== '0px') bs[i].style.paddingRight = '0px';
    }
  }

  // ---- 原版风格的小部件（v0.4.0）----
  // 1) 4 个主标签加 data-wtm-label（CSS ::after 显示 聊天/更新/社群/通话）
  // 2) 原版 4 标签没有「自己」，隐藏后 WA 设置没了入口 → 在聊天列表头部注入 ⚙ 按钮，
  //    点击=点隐藏的「自己」按钮
  // 3) 原版把频道放在「更新」页里 → 动态面板头部注入「频道」入口，点击=点隐藏的「频道」按钮
  var TAB_LABELS = { '对话': '聊天', '动态': '更新', '社群': '社群', '通话': '通话' };
  function enhanceChrome() {
    var hdr = document.querySelector('header[data-testid="chatlist-header"]');
    if (hdr) {
      var bs = hdr.querySelectorAll('button[aria-label]');
      for (var i = 0; i < bs.length; i++) {
        var lab = TAB_LABELS[bs[i].getAttribute('aria-label')];
        if (lab && bs[i].getAttribute('data-wtm-label') !== lab) bs[i].setAttribute('data-wtm-label', lab);
      }
    }
    // v0.4.8：聊天页头部搜索按钮（原版没有）——按 svg title 兜底（跨语言）
    var hb = document.querySelectorAll('#main header button');
    var hh = document.querySelector('#main header');
    for (var k = 0; k < hb.length; k++) {
      var tt = hb[k].querySelector('title');
      if (!tt || tt.textContent !== 'ic-search') continue;
      if (hb[k].style.display !== 'none') hb[k].style.display = 'none';
      // v0.4.9：搜索按钮隐藏后，它的 3 层 0 宽包装（还带 8px margin）和旁边的 1px 竖线
      // 分隔符仍占位 → 摄像机图标被顶在中间（用户：摄像机要靠右）。一起藏掉。
      var up = hb[k].parentElement;
      while (up && up !== hh && up.getBoundingClientRect().width < 1) {
        if (up.style.display !== 'none') up.style.display = 'none';
        up = up.parentElement;
      }
      if (up && up !== hh) {
        var kids = up.children;
        for (var s = 0; s < kids.length; s++) {
          var kr = kids[s].getBoundingClientRect();
          // 0 宽残留占位（隐藏按钮的兄弟层，行 gap:8px 下仍多出 8px）+ 1px 竖线分隔符
          if ((kr.width < 1 || (kr.width <= 1 && kr.height > 8)) && kids[s].style.display !== 'none') {
            kids[s].style.display = 'none';
          }
        }
      }
    }
    // v0.5.1：让摄像机图标贴近右侧 ⋮（原版排版）
    try { tightenHeaderRight(); } catch (x) {}
    if (!document.getElementById('wtm-settings-btn')) {
      var nc = document.querySelector('button[aria-label="新聊天"]');
      var rh = nc ? nc.closest('header') : null;
      if (rh) {
        var sb = document.createElement('button');
        sb.id = 'wtm-settings-btn';
        sb.textContent = '\u2699';
        sb.title = '菜单';
        // v0.4.2：原生标题栏及其 ⋮ 菜单已删除 → 原 ⋮ 的 5 项（设置/字体放大/字体缩小/
        // 刷新/重新配对）挪到这个 ⚙ 菜单里；原「点齿轮直接开 WA 设置」保留为最后一项
        sb.addEventListener('click', function (e) { e.stopPropagation(); toggleAppMenu(); });
        // 插到头部 ⋮ 菜单同一行的 flex 容器里（原版那行是 摄像头+⋮）
        var menu = rh.querySelector('button[aria-label="菜单"]');
        var flex = menu ? menu.closest('div.x78zum5') : null; // x78zum5 = WA 的 display:flex
        if (flex) flex.insertBefore(sb, flex.firstChild);
        else if (menu && menu.parentElement) menu.parentElement.insertBefore(sb, menu);
        else rh.appendChild(sb);
      }
    }
    if (!document.getElementById('wtm-channels-entry')) {
      var titles = document.querySelectorAll('.two > div.wtm-panel [data-testid="drawer-title-body"]');
      for (var j = 0; j < titles.length; j++) {
        if ((titles[j].textContent || '').trim() === '动态') {
          var row = titles[j].parentElement;
          if (row) {
            var chip = document.createElement('div');
            chip.id = 'wtm-channels-entry';
            chip.textContent = '频道';
            chip.addEventListener('click', function () {
              var ch = document.querySelector('header[data-testid="chatlist-header"] button[aria-label="频道"]');
              if (ch) ch.click();
            });
            row.appendChild(chip);
          }
          break;
        }
      }
    }
  }

  // ---- 对齐原版的 ⋮ 菜单（v0.4.1）----
  // 原版四个页面的 ⋮ 菜单最后都有「设置」；WA Web 的菜单没有（聊天: 新建群组/已加星标消息/
  // 选择对话/应用锁/退出；更新: 动态隐私；通话: 选择通话/清除通话记录；社群: 没有 ⋮）。
  // 做法：菜单打开时克隆最后一个 menuitem 追加「设置」，点击 = 点隐藏的「自己」按钮。
  function openSettings() {
    var self = document.querySelector('header[data-testid="chatlist-header"] button[aria-label="自己"]');
    if (self) self.click();
  }
  function closeWaMenu() {
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    } catch (x) {}
  }
  function enhanceMenu() {
    var items = document.querySelectorAll('[role="menuitem"]');
    if (!items.length) return;
    // 只在 WA 原生菜单里插（我们自己建的项也有 role=menuitem，别重复插）
    for (var i = 0; i < items.length; i++) {
      if (items[i].getAttribute('aria-label') === '设置') return;
    }
    var last = items[items.length - 1];
    var wrap = last.parentElement;            // span[role=none]
    var list = wrap ? wrap.parentElement : null;
    if (!list) return;
    // v0.4.1 修：原来 cloneNode(WA 的菜单项) 后 React 重渲染会把克隆项文字洗成相邻项
    // （实测通话菜单变成「⚙选择通话」+原项变「设置」）。改成自建 DOM + 内联样式。
    var span = document.createElement('span');
    span.setAttribute('role', 'none');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute('aria-label', '设置');
    btn.style.cssText = 'display:flex;align-items:center;width:100%;height:36px;padding:0;' +
      'background:none;border:0;font-family:inherit;font-size:13.333px;color:#0a0a0a;text-align:left;cursor:pointer;box-sizing:border-box;';
    var ico = document.createElement('span');
    ico.textContent = '\u2699';
    ico.style.cssText = 'width:40px;height:18px;display:inline-flex;align-items:center;justify-content:center;font-size:18px;line-height:18px;flex:0 0 auto;';
    var lbl = document.createElement('span');
    lbl.textContent = '设置';
    btn.appendChild(ico);
    btn.appendChild(lbl);
    btn.addEventListener('click', function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      closeWaMenu();
      setTimeout(openSettings, 80);
    });
    span.appendChild(btn);
    list.appendChild(span);
  }

  // 社群页：WA Web 社群面板没有 ⋮ 按钮 → 注入一个（原版社群页有 ⋮：活动/设置）
  var commMenuEl = null;
  function closeCommMenu() {
    if (commMenuEl) { try { commMenuEl.remove(); } catch (x) {} commMenuEl = null; }
  }
  function toggleCommMenu() {
    if (commMenuEl) { closeCommMenu(); return; }
    commMenuEl = document.createElement('div');
    commMenuEl.id = 'wtm-comm-menu';
    var it = document.createElement('div');
    it.className = 'wtm-comm-menu-item';
    it.textContent = '设置';
    it.addEventListener('click', function () { closeCommMenu(); openSettings(); });
    commMenuEl.appendChild(it);
    document.body.appendChild(commMenuEl);
    setTimeout(function () {
      document.addEventListener('pointerdown', function (ev) {
        if (commMenuEl && !commMenuEl.contains(ev.target)) closeCommMenu();
      }, { once: true, capture: true });
    }, 0);
  }
  function ensureCommunityMenuBtn() {
    if (document.getElementById('wtm-comm-menu-btn')) return;
    var titles = document.querySelectorAll('.two > div.wtm-panel [data-testid="drawer-title-body"]');
    for (var i = 0; i < titles.length; i++) {
      if ((titles[i].textContent || '').trim() === '社群') {
        var row = titles[i].parentElement;
        if (!row) continue;
        var b = document.createElement('button');
        b.id = 'wtm-comm-menu-btn';
        b.textContent = '\u22ee';
        b.title = '菜单';
        b.addEventListener('click', function (e) { e.stopPropagation(); toggleCommMenu(); });
        row.appendChild(b);
        break;
      }
    }
  }

  // 聊天页顶部 ⚙ 的应用菜单（v0.4.2：原原生标题栏 ⋮ 的菜单项搬到这里）
  var appMenuEl = null, appMenuDocBound = false;
  function closeAppMenu() {
    if (appMenuEl) { try { appMenuEl.remove(); } catch (x) {} appMenuEl = null; }
  }
  function appAct(name) {
    try { window.WTNative && WTNative.appAction(name); } catch (x) {}
  }
  function bindAppMenuOutside() {
    if (appMenuDocBound) return;
    appMenuDocBound = true;
    document.addEventListener('pointerdown', function (ev) {
      if (!appMenuEl) return;
      var g = document.getElementById('wtm-settings-btn');
      if (g && (ev.target === g || (g.contains && g.contains(ev.target)))) return;
      if (!appMenuEl.contains(ev.target)) closeAppMenu();
    }, true);
  }
  function toggleAppMenu() {
    if (appMenuEl) { closeAppMenu(); return; }
    var items = [
      ['设置', function () { appAct('appSettings'); }],
      ['字体放大', function () { appAct('zoomIn'); }],
      ['字体缩小', function () { appAct('zoomOut'); }],
      ['刷新', function () { appAct('reload'); }],
      ['重新配对', function () { appAct('relink'); }]
    ];
    appMenuEl = document.createElement('div');
    appMenuEl.id = 'wtm-app-menu';
    for (var i = 0; i < items.length; i++) {
      (function (it) {
        var row = document.createElement('div');
        row.className = 'wtm-app-menu-item';
        row.textContent = it[0];
        row.addEventListener('click', function () { closeAppMenu(); it[1](); });
        appMenuEl.appendChild(row);
      })(items[i]);
    }
    document.body.appendChild(appMenuEl);
    bindAppMenuOutside();
  }

  // v0.4.6：WA 给图片/相册写死像素尺寸（image-thumb 宽 330px、相册 grid 列 165px×2），
  // 是按桌面逻辑算的 —— 360 CSS 宽的手机上 65+330=395>360 → 右侧被裁（时间戳/号码/相册右列
  // 看不见）。这里按视口宽度等比缩：相册整块 CSS zoom；单图按比例缩 image-thumb 内联宽高。
  function fitMedia() {
    if (!document.querySelector('#main')) return;
    var maxW = Math.max(120, window.innerWidth - 84);
    // 相册：内部 grid 列宽写死 px，只能在整块上 zoom（zoom 后 gBCR 仍报原宽，天然幂等）
    var albums = document.querySelectorAll('#main [data-testid="media-album"]');
    for (var i = 0; i < albums.length; i++) {
      var a = albums[i];
      var aw = a.getBoundingClientRect().width;
      // 虚拟列表会复用节点：消息换了就重置基准宽
      var mEl = a.closest ? a.closest('[data-testid^="conv-msg-"]') : null;
      var mid = mEl ? mEl.getAttribute('data-testid') : '';
      if (mid && a.dataset.wtmMsg !== mid) {
        try { a.dataset.wtmMsg = mid; delete a.dataset.wtmBaseW; } catch (x) {}
      }
      // 基准宽用 dataset 记（取观察到的最大值）：某些 WebView 的 gBCR 会返回 zoom 后的宽，
      // 若拿当前宽反复算会 zoom 在 0.82↔1 之间振荡（用户：多图一直在缩放）。
      var base = parseFloat(a.dataset.wtmBaseW || '0');
      if (aw > base) { base = aw; try { a.dataset.wtmBaseW = String(base); } catch (x) {} }
      if (!(base > 0)) continue;
      var z = base > maxW ? (maxW / base) : 1;
      var zs = String(Math.round(z * 1000) / 1000);
      if (a.style.zoom !== zs) {
        try { a.style.zoom = zs; } catch (x) {}
      }
    }
    // 单图（不在相册里的 image-thumb）
    var thumbs = document.querySelectorAll('#main [data-testid="image-thumb"]');
    for (var j = 0; j < thumbs.length; j++) {
      var el = thumbs[j];
      if (el.closest && el.closest('[data-testid="media-album"]')) continue;
      var w = parseFloat(el.style.width);
      var h = parseFloat(el.style.height);
      if (!(w > 0) || w <= maxW) continue;
      var k = maxW / w;
      el.style.width = Math.round(w * k) + 'px';
      if (h > 0) el.style.height = Math.round(h * k) + 'px';
    }
  }

  // ---- 相机：默认后置 + 翻转按钮（v0.5.6）----
  // WA Web 的 getUserMedia 不传 facingMode → Android WebView 给前置，且它自己的拍照
  // 界面没有翻转键（用户实测反馈）。这里 ① 包装 getUserMedia，默认按 _wtmFacing 请求；
  // ② 相机界面（页面上出现可见 <video>）挂一个翻转按钮，切换 facing 并换流。
  // facingMode 用 ideal 不用 exact：设备没有该摄像头时 exact 会直接抛错。
  var _wtmFacing = 'environment';
  try {
    var _md = navigator.mediaDevices;
    if (_md && !_md.__wtmPatched) {
      var _origGUM = _md.getUserMedia ? _md.getUserMedia.bind(_md) : null;
      if (_origGUM) {
        _md.getUserMedia = function (c) {
          try {
            if (c && c.video) {
              var v = (typeof c.video === 'object' && c.video) ? c.video : {};
              c = { audio: c.audio, video: Object.assign({}, v, { facingMode: { ideal: _wtmFacing } }) };
            }
          } catch (e) {}
          return _origGUM(c);
        };
        _md.__wtmPatched = true;
      }
    }
  } catch (e) {}

  var FLIP_PATH = 'M12 6V3L8 7l4 4V8c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46' +
    'C19.54 17.03 20 15.57 20 14c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8' +
    'L5.24 9.74C4.46 10.97 4 12.43 4 14c0 4.42 3.58 8 8 8v3l4-4-4-4v3z';

  function enhanceCamera() {
    // 找可见的相机预览 <video>（WA 的拍照界面）
    var vid = null, vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var r = vids[i].getBoundingClientRect();
      if (r.width > 120 && r.height > 120) { vid = vids[i]; break; }
    }
    var OURS = ['wtm-flip-btn', 'wtm-cam-close', 'wtm-cam-torch', 'wtm-cam-gallery', 'wtm-cam-modes'];
    if (!vid) {
      for (var z = 0; z < OURS.length; z++) { var o = document.getElementById(OURS[z]); if (o) o.remove(); }
      return;
    }
    // 相机弹窗 = 从 video 往上第一个含标题(h1..h6)的祖先（实测 = 那个 absolute 的「拍照」弹窗）
    var dlg = null, p = vid;
    while (p && p !== document.body) {
      if (p.querySelector && p.querySelector('h1,h2,h3,h4,h5,h6')) { dlg = p; break; }
      p = p.parentElement;
    }
    if (dlg) {
      if (dlg.getAttribute('data-wtm-cam') !== '1') dlg.setAttribute('data-wtm-cam', '1');
      // 祖先若带 transform（WA 容器动画残留 → 营地包含块），fixed 的取景/按钮就会相对它定位：
      // 实测 video 盒子跑到 [-14,1,412,683]（右边一条黑边）。同一个坑，清掉。
      try { clearTrapAncestors(dlg); } catch (x) {}
      var head = dlg.querySelector('header');
      if (head && head.getAttribute('data-wtm-cam-head') !== '1') head.setAttribute('data-wtm-cam-head', '1');
      // 底部那条灰底控件栏：整行宽、高 60~140、在半屏以下、有实底
      if (!dlg.querySelector('[data-wtm-cam-bar]')) {
        var ds = dlg.querySelectorAll('div'), vw0 = window.innerWidth, vh0 = window.innerHeight;
        for (var k = 0; k < ds.length; k++) {
          var kb = ds[k].getBoundingClientRect();
          if (Math.abs(kb.width - vw0) < 6 && kb.height > 50 && kb.height < 150 && kb.top > vh0 * 0.55) {
            var bg = getComputedStyle(ds[k]).backgroundColor;
            if (bg && bg !== 'rgba(0, 0, 0, 0)') { ds[k].setAttribute('data-wtm-cam-bar', '1'); break; }
          }
        }
      }
      // 取景层：从 video 一路到 dialog 的祖先（含自拍镜像那层 scaleX(-1)）都撑成满屏。
      // 镜像层的 transform 会成为 fixed 的包含块 → video 用 position:fixed 会算出 -87 偏移（右侧黑边），
      // 所以改成整条链 absolute + 100vw×100vh。
      var stg = vid;
      while (stg && stg !== dlg) { if (stg.getAttribute('data-wtm-cam-stage') !== '1') stg.setAttribute('data-wtm-cam-stage', '1'); stg = stg.parentElement; }
      // 快门（WA 自己的「拍照」键，60x60 方圆形）
      if (!dlg.querySelector('[data-wtm-cam-shutter]')) {
        var bs = dlg.querySelectorAll('button, [role="button"]');
        for (var b = 0; b < bs.length; b++) {
          if (head && head.contains(bs[b])) continue;
          var q = bs[b].getBoundingClientRect();
          if (q.width >= 40 && q.width <= 96 && Math.abs(q.width - q.height) < 8) { bs[b].setAttribute('data-wtm-cam-shutter', '1'); break; }
        }
      }
    }

    // 「译」悬浮球 z-index 极高（2147483000），会浮在取景画面上 → 相机打开时藏掉（clampOverlays 那边也要认这个状态）
    var fab0 = document.querySelector('.wtrans-compose-btn');
    if (fab0 && fab0.style.display !== 'none') fab0.style.display = 'none';

    // ---- 右上：手电筒（只有设备支持 torch 才出现；WA 网页版没有这个键）----
    var track = null;
    try { track = vid.srcObject && vid.srcObject.getVideoTracks ? vid.srcObject.getVideoTracks()[0] : null; } catch (x) {}
    var caps = null;
    try { caps = track && track.getCapabilities ? track.getCapabilities() : null; } catch (x) {}
    var canTorch = !!(caps && caps.torch);
    var tb = document.getElementById('wtm-cam-torch');
    if (!canTorch) { if (tb) tb.remove(); }
    else if (!tb) {
      tb = document.createElement('div');
      tb.id = 'wtm-cam-torch';
      tb.setAttribute('role', 'button');
      tb.title = '手电筒';
      tb.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 2h10v3H7z"/><path fill="currentColor" d="M8 6h8l1 3v12H7V9z"/><path id="wtm-cam-torch-off" d="M4 4l16 16" stroke="#fff" stroke-width="2" fill="none"/></svg>';
      tb.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        var t = null, vs = document.querySelectorAll('video');
        for (var k = 0; k < vs.length; k++) if (vs[k].srcObject && vs[k].getBoundingClientRect().width > 120) { t = vs[k].srcObject.getVideoTracks()[0]; break; }
        if (!t || !t.applyConstraints) return;
        var on = tb.getAttribute('data-on') === '1';
        try { t.applyConstraints({ advanced: [{ torch: !on }] }); tb.setAttribute('data-on', on ? '0' : '1'); } catch (x) {}
      });
      document.body.appendChild(tb);
    }

    // ---- 左上：关闭（点 WA 自己那个藏在 header 里的关闭键）----
    if (!document.getElementById('wtm-cam-close')) {
      var cb = document.createElement('div');
      cb.id = 'wtm-cam-close';
      cb.setAttribute('role', 'button');
      cb.title = '关闭';
      cb.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
      cb.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        var h = document.querySelector('[data-wtm-cam] header button');
        if (h) h.click();
      });
      document.body.appendChild(cb);
    }

    // ---- 左下：相册（原版是最近照片缩略图条，WebView 拿不到系统相册；
    //      做成打开 WA 的「照片和视频」选择器，功能最接近）----
    if (!document.getElementById('wtm-cam-gallery')) {
      var gb = document.createElement('div');
      gb.id = 'wtm-cam-gallery';
      gb.setAttribute('role', 'button');
      gb.title = '相册';
      gb.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21 19V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2zM8.5 13.5l2.5 3 3.5-4.5 4.5 6H5l3.5-4.5z"/></svg>';
      gb.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        var h = document.querySelector('[data-wtm-cam] header button');
        if (h) h.click();
        setTimeout(function () {
          var at = document.querySelector('#main footer [data-wtm-role="attach"] button, #main footer [data-wtm-role="attach"] [role="button"]');
          if (at) at.click();
          setTimeout(function () {
            var items = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]');
            for (var m = 0; m < items.length; m++) {
              var tx = (items[m].textContent || '').trim();
              if (tx.indexOf('照片') >= 0 || /photos/i.test(tx)) { items[m].click(); return; }
            }
          }, 300);
        }, 250);
      });
      document.body.appendChild(gb);
    }

    // ---- 底部黑条：原版「视频 / 照片 / 视频留言」，照片是选中态 ----
    if (!document.getElementById('wtm-cam-modes')) {
      var md = document.createElement('div');
      md.id = 'wtm-cam-modes';
      md.innerHTML = '<span>视频</span><span class="on">照片</span><span>视频留言</span>';
      document.body.appendChild(md);
    }

    // ---- 右下：翻转（沿用原来的 #wtm-flip-btn，位置/样式在 css 里改成原版圆钮）----
    if (!document.getElementById('wtm-flip-btn')) {
      var btn = document.createElement('div');
      btn.id = 'wtm-flip-btn';
      btn.setAttribute('role', 'button');
      btn.title = '翻转摄像头';
      btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="' + FLIP_PATH + '"/></svg>';
      btn.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        _wtmFacing = _wtmFacing === 'environment' ? 'user' : 'environment';
        var v = null, vs = document.querySelectorAll('video');
        for (var k = 0; k < vs.length; k++) {
          var rr = vs[k].getBoundingClientRect();
          if (rr.width > 120 && rr.height > 120) { v = vs[k]; break; }
        }
        if (!v || !v.srcObject) return;
        try { v.srcObject.getTracks().forEach(function (t) { t.stop(); }); } catch (x) {}
        navigator.mediaDevices.getUserMedia({ video: true, audio: false }).then(function (s) {
          v.srcObject = s;
        }).catch(function () {});
      });
      document.body.appendChild(btn);
    }
  }

  // ---- 录音界面（v0.5.10）----
  // 原版：白卡片两行（上行 0:00 + 波形 + 阅后即删①；下行 粉圆垃圾桶 + 灰色大胶囊「⏸ 暂停」+ 绿发送圆）。
  // WA Web 是单行 5 个 40px 小图标（还有一个红点）。这里只打标记，视觉/排版在 mobile.css（grid 重排）。
  // 注意 aria-label 随语言变：暂停/继续、取消、发送、阅后即删；认不到就退回原样不影响录音。
  function styleRecorder() {
    var mains = document.querySelectorAll('#main footer');
    if (!mains.length) return;
    var f = mains[mains.length - 1];
    var pause = f.querySelector('[aria-label="暂停录制"], [aria-label="继续录制"]');
    if (!pause) {
      // 暂停↔继续切换时 WA 会瞬时移除按钮：只要「取消/发送」还在就保留标记，
      // 否则整卡片会掉一帧布局（用户看到椭圆背景瞬间变成长方形）
      if (f.querySelector('[aria-label="取消"]') || f.querySelector('[aria-label="发送"]')) return;
      var old = f.querySelector('[data-wtm-rec]');
      if (old) { old.removeAttribute('data-wtm-rec'); old.removeAttribute('data-wtm-rec-paused'); }
      return;
    }
    var del = f.querySelector('[aria-label="取消"]');
    var send = f.querySelector('[aria-label="发送"]');
    if (!del || !send) return;
    // 同时装下 取消/暂停/发送 的最小祖先 = 装着 5 个控件的那个容器
    var box = pause.parentElement;
    while (box && box !== f) {
      if (box.contains(del) && box.contains(send) && box.contains(pause)) break;
      box = box.parentElement;
    }
    if (!box || box === f) return;
    var kids = [];
    for (var i = 0; i < box.children.length; i++) {
      if (box.children[i].getBoundingClientRect().width > 2) kids.push(box.children[i]);
    }
    if (kids.length < 4) return;
    if (box.getAttribute('data-wtm-rec') !== '1') box.setAttribute('data-wtm-rec', '1');
    // 暂停态：按钮 aria 变成「继续录制」→ 给容器打标记，CSS 把胶囊上的文案换成「继续」
    if (f.querySelector('[aria-label="暂停录制"]')) box.removeAttribute('data-wtm-rec-paused');
    else box.setAttribute('data-wtm-rec-paused', '1');
    for (var j = 0; j < kids.length; j++) {
      var c = kids[j], role;
      if (c.contains(del)) role = 'del';
      else if (c.contains(pause)) role = 'pause';
      else if (c.contains(send)) role = 'send';
      else if (c.querySelector('[aria-label*="阅后即删"], [aria-label*="阅后"]')) role = 'once';
      else role = 'timer';
      if (c.getAttribute('data-wtm-rec-role') !== role) c.setAttribute('data-wtm-rec-role', role);
      // 计时组里的红点（无子节点、有背景色的小 div）→ 打标记让 CSS 隐藏（原版没有红点）
      if (role === 'timer') {
        var ds = c.querySelectorAll('div');
        for (var k = 0; k < ds.length; k++) {
          var dx = ds[k];
          if (dx.children.length) continue;
          var r = dx.getBoundingClientRect();
          if (r.width < 16 && r.height < 16) {
            var bg = getComputedStyle(dx).backgroundColor;
            if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') dx.setAttribute('data-wtm-rec-dot', '1');
          }
        }
      }
    }
  }

  // ---- 附件（回形针）菜单改成原版手机 WhatsApp 的底部网格面板（v0.5.16）----
  // 原版：白底圆角面板 + 顶部拖拽把手 + 图标在上文字在下的四列网格（相册/相机/位置/联系人…）。
  // WA Web 是 141x36 的竖排列表。这里只打标记（视觉在 mobile.css），并按原版顺序重排；
  // 投票 / 新建贴图 / 设置 按用户要求不放在里面（CSS 隐藏）。识别优先 svg <title>，aria 兜底。
  var ATTACH_ICONS = {
    'ic-filter-filled': 'photo',
    'ic-photo-camera-filled': 'camera',
    'ic-person-filled': 'contact',
    'ic-description-filled': 'doc',
    'ic-headphones-filled': 'audio',
    'wds-ic-poll': 'poll',
    'wds-ic-sticker-plus-create-filled': 'sticker'
  };
  var ATTACH_LABELS = { '照片和视频': 'photo', '相机': 'camera', '联系人': 'contact', '文档': 'doc', '音频': 'audio', '投票': 'poll', '新建贴图': 'sticker' };
  var ATTACH_ORDER = ['photo', 'camera', 'contact', 'doc', 'audio'];

  var _attachAt = 0;
  function styleAttachMenu(force) {
    var nowA = Date.now();
    // 观察器很密，节流（重排本身会产生 childList 变更）。
    // 但**首次出现**必须当帧就跑：节流会让菜单先以 WA 原样出现 ~190ms
    // （实测 t=290 出现 8 个 menuitem、t=483 才打上 data-wtm-attach-*），
    // 这就是用户看到的「点回形针时原卡片闪一下」。
    if (!force && nowA - _attachAt < 300) return;
    _attachAt = nowA;
    var items = document.querySelectorAll('[role="menuitem"]');
    if (items.length < 3) return;
    var found = {}, first = null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i], svg = it.querySelector('svg'), t = svg ? svg.querySelector('title') : null;
      var key = (t && ATTACH_ICONS[t.textContent]) || ATTACH_LABELS[(it.getAttribute('aria-label') || '').trim()];
      if (!key) continue;
      if (!found[key]) { found[key] = it; if (!first) first = it; }
    }
    if (!found.photo || !found.camera) return;   // 只认附件菜单，别的菜单不动
    var list = first.parentElement;
    if (!list) return;
    if (list.getAttribute('data-wtm-attach-list') !== '1') list.setAttribute('data-wtm-attach-list', '1');
    // 白底圆角阴影那层 = 面板卡片（先找到，后面标记条目要扫整张卡片）
    var card = list;
    while (card && card !== document.body) {
      var cs0 = getComputedStyle(card);
      if (cs0.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs0.borderRadius !== '0px') break;
      card = card.parentElement;
    }
    if (card && card !== document.body && card.getAttribute('data-wtm-attach-card') !== '1') {
      card.setAttribute('data-wtm-attach-card', '1');
    }
    // 没在保留清单里的条目（设置、以后新增的项）统一标 other 隐藏。
    // 注意「设置」不在 list 容器里（WA 把它放在卡片下另一个分组），所以扫描范围是整张卡片。
    var kids = (card && card.contains(list) ? card : list).querySelectorAll('[role="menuitem"]');
    for (var k = 0; k < kids.length; k++) {
      var el = kids[k], kk = null;
      for (var key2 in found) if (found[key2] === el) kk = key2;
      if (!kk) {
        var s2 = el.querySelector('svg'), t2 = s2 ? s2.querySelector('title') : null;
        kk = (t2 && ATTACH_ICONS[t2.textContent]) || ATTACH_LABELS[(el.getAttribute('aria-label') || '').trim()] || 'other';
      }
      if (el.getAttribute('data-wtm-attach-item') !== kk) el.setAttribute('data-wtm-attach-item', kk);
    }
    // 按原版顺序重排。护栏：顺序已经对了就一个节点都不要动 ——
    // appendChild 本身就是 childList 变更，会再触发 MutationObserver，无条件移动会死循环把页面卡死。
    var want = ATTACH_ORDER.filter(function (k) { return found[k] && found[k].parentElement === list; });
    var cur = [];
    for (var c2 = 0; c2 < list.children.length; c2++) {
      for (var k3 in found) if (found[k3] === list.children[c2]) { cur.push(k3); break; }
    }
    var sig = want.join(',');
    // 双重护栏：DOM 顺序已对 或 已经按这个顺序排过 → 一个节点都不动（否则 childList 变更
    // 会再触发 MutationObserver，形成死循环把渲染线程跑满、CDP 全部超时）
    var same = cur.length === want.length && cur.every(function (v, ix) { return v === want[ix]; });
    if (!same && list.getAttribute('data-wtm-attach-order') !== sig) {
      for (var o = 0; o < want.length; o++) list.appendChild(found[want[o]]);
      list.setAttribute('data-wtm-attach-order', sig);
    }
    // WA 把弹层放在一个 fixed + translate(...) 的锚点里：祖先带 transform 会让我们的
    // position: fixed 退化成「相对该祖先」，宽度也按它算（结果只有 150px）→ 找到并清掉 transform
    var anc = card ? card.parentElement : null;
    while (anc && anc !== document.body) {
      var trs = getComputedStyle(anc).transform;
      if (trs && trs !== 'none') {
        if (anc.getAttribute('data-wtm-attach-anchor') !== '1') anc.setAttribute('data-wtm-attach-anchor', '1');
        break;
      }
      anc = anc.parentElement;
    }
  }

  // ---- 浮层钳制（v0.5.18）----
  // WA Web 按桌面两栏排版算浮层：「发送联系人」的 chat-modal 实测 436px 宽（x=-4，两侧各裁 12px），
  // 其祖先 confirm-popup 里还有一层 748px 宽的容器；选完联系人点发送后的 drawer-middle 用
  // transform 排到侧栏右边（实测 x=401，几乎整个在屏外）。这里只在「真的溢出视口」时把它钉到视口，
  // 不溢出的小对话框（如「要放弃所做选择吗？」）完全不动。
  var clampAt = 0, clampCount = 0, shrinkTick = false, urgentClampTimer = null;
  window.__clamp = function () { clampOverlays(); return document.querySelectorAll('.wtm-fs[data-wtm-clamp]').length; };

  // 逐 mutation 的廉价探针：只看已知浮层容器，命中「大块且被右缘裁」就立刻强制钳一次。
  function kickPods() {
    var vw = window.innerWidth, vh = window.innerHeight;
    var list = document.querySelectorAll('[data-testid="confirm-popup"], [data-testid="chat-modal"], [data-testid="drawer-fullscreen"], [data-testid="drawer-middle"], [data-testid="drawer-right"]');
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (e.classList.contains('wtm-fs')) continue;
      var r = e.getBoundingClientRect();
      if (r.width < vw * 0.55 || r.height < vh * 0.4) continue;
      var gap = Math.max(r.left, 0) + Math.max(vw - r.right, 0);
      // 和 clampOverlays 里那支一样的例外：chat-modal 在用户手机上是满宽的（403），
      // 溢出/留白判据不成立 → 这里会跳过它 → 只能等 200ms 节流才钉 → 用户看到的那一下闪烁
      // （实测模拟器 412 下它是 436 宽所以不闪，真机才闪）。
      if (e.getAttribute('data-testid') !== 'chat-modal' && r.right <= vw + 4 && gap <= 24) continue;
      var cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.01) continue;
      if (!((e.innerText || '').trim() || e.querySelector('button, input, img'))) continue;
      clampOverlays(true);
      // 常规钳的命中测试在淡入动画期间会失败（WA 动画时给浮层 pointer-events:none，
      // elementFromPoint 命中不到它自己）→ 只能等动画结束，实测那 110ms 的偏心卡片就是它。
      // 轻探这边已经验过 大块+被右缘裁+有内容+可见，直接钉。
      if (!e.classList.contains('wtm-fs') && !e.querySelector('.wtm-fs[data-wtm-clamp]') &&
          !(e.parentElement && e.parentElement.closest('.wtm-fs[data-wtm-clamp]'))) {
        e.classList.add('wtm-fs');
        e.setAttribute('data-wtm-clamp', '1');
        clearTrapAncestors(e);
        shrinkTree(e, vw);
      }
      return;
    }
  }


  // WA 弹层外层容器会留一个 transform（实测 confirm-popup 动画结束后是 matrix(1,0,0,1,0,0)）。
  // transform 祖先给 position:fixed 创建包含块 → 钉住的 chat-modal 变成相对它定位，
  // 第二次打开面板时盒子回到 [-4,25,412,628]（用户反馈「第一次行，第二次不行」）。
  // 所以每次钳住后都清掉祖先链上的 transform/filter/perspective/will-change。
  function clearTrapAncestors(e) {
    var p = e.parentElement, k = 0;
    while (p && k++ < 8) {
      var cs = getComputedStyle(p);
      if (cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none' ||
          (cs.willChange || '').indexOf('transform') >= 0 || cs.contain === 'paint' || cs.contain === 'layout') {
        p.classList.add('wtm-nt');
      }
      p = p.parentElement;
    }
  }

  function clampOverlays(force) {
    var now = Date.now();
    if (!force && now - clampAt < 200) return;
    clampAt = now;
    shrinkTick = (++clampCount % 5 === 0);
    var vw = window.innerWidth;
    var nodes = document.querySelectorAll('[data-testid="drawer-left"], [data-testid="drawer-middle"], [data-testid="drawer-fullscreen"], [data-testid="chat-modal"]');
    for (var i = 0; i < nodes.length; i++) {
      var e = nodes[i], r = e.getBoundingClientRect(), cs = getComputedStyle(e);
      var visible = r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none';
      var mine = e.getAttribute('data-wtm-clamp') === '1';
      if (!visible) {
        if (mine) { e.classList.remove('wtm-fs'); e.removeAttribute('data-wtm-clamp'); }
        continue;
      }
      // 只在「真的溢出视口」时钉一次；钉住后它就不溢出了，**不能再据此撤销**，
      // 否则钉→量到不溢出→松→又溢出，界面每 200ms 抖一次（实测就是这样抖的）。
      if (!mine) {
        // WA 常驻三个空壳抽屉（drawer-left/middle/right）：visibility:visible、opacity:1 但
        // innerText 为空、没有交互子节点（实测）。不先排掉它们，钉上去就是盖住界面的白板。
        if (!(e.innerText || '').trim() && !e.querySelector('button, input, img, [role="menuitem"], [role="dialog"]')) continue;
        // 只钉「用户真的在看」的浮层：按落在视口里的比例算。
        // 空的状态抽屉（drawer-middle）平时停在桌面两栏右侧、347px 里只露 11px（3%），
        // 钉成全屏就是一张盖住整个界面的白板（实测联系人面板被盖成全白）；
        // 而被裁的联系人面板/发送确认面板露出 89% 以上，必须钉。
        var inside = Math.min(r.right, vw) - Math.max(r.left, 0);
        if (inside / r.width < 0.5) continue;
        // 触发条件不只是「溢出视口」：用户反馈「要将 1 位联系人的信息发送到…」面板
        // **偏心不居中**（实测 drawer-left 在 412 视口里占 64..401，左右各留白），
        // 所以左右留白合计超过 24px 也要钉成整屏。
        var gap = Math.max(r.left, 0) + Math.max(vw - r.right, 0);
        // 「发送联系人」面板（chat-modal）在用户真机上本来就占满屏宽（403 正好等于视口），
        // 于是「溢出/留白」这条判据不成立 → 从来轮不到钉 → 它就按 WA 自己的排版挂在
        // 聊天标题栏下面（用户截图：上方露出返回箭头+联系人名，下方露出输入条）。
        // 用户要求「将附图状态也改成全屏」→ chat-modal 一律整屏
        // （CSS 里已给它留出底部输入条：html.wtm .wtm-fs[data-testid="chat-modal"]）。
        var alwaysFull = e.getAttribute('data-testid') === 'chat-modal';
        if (!alwaysFull && r.width <= vw + 1 && gap <= 24) continue;
        // 再加一道命中测试：该点必须真的画的是它自己（不是别的已钉浮层）。
        // 只按可见比例判会翻车：联系人面板钉成全屏后，空的 drawer-middle 也跟着被排到
        // x=0 变成 100% 可见，钉上去就是一张盖住联系人列表的白板（实测全白）。
        if (!hitsSelf(e, r, vw, window.innerHeight)) continue;
        e.classList.add('wtm-fs');
        e.setAttribute('data-wtm-clamp', '1');
      }
      clearTrapAncestors(e);
      // 钉住之后，WA 早先按宽容器算好的内层宽度（popup-contents 436、虚拟列表条目 430）
      // 不会自己重算，仍会溢出 → 子层一并收进来
      shrinkTree(e, vw);
    }
    genericClamp(vw, force);
    unpinStale(vw);

    // 悬浮「译」默认贴在输入条右下，正好压在「发送联系人」面板的绿色发送箭头上
    // （实测两者矩形重叠，点箭头实际点中「译」→ 用户以为按钮没反应）。
    // 面板开着就把它藏起来，关掉自动回来；用户拖过的位置不动。
    var fab = document.querySelector('.wtrans-compose-btn');
    if (fab) {
      var wantHide = !!document.querySelector('[data-testid="chat-modal"]') || !!document.querySelector('[data-wtm-cam]');
      if (wantHide !== (fab.style.display === 'none')) fab.style.display = wantHide ? 'none' : '';
    }
  }

  // 撤销钉住。只看 rect/display 不够：WA 关掉面板后元素常常还停在原位，
  // 于是一张 100vw 的米色板会一直盖着界面（实测 403 视口下就留下过一个这种残留）。
  // 所以再加「还画得着吗」这一路：连续 10 拍（≈2s）命中不到自己、且此刻没有别的
  // 已钉浮层正当红（有就是被合法地压在下面，不算失效），就摘掉。
  function unpinStale(vw) {
    var pinned = document.querySelectorAll('.wtm-fs[data-wtm-clamp]');
    var vh = window.innerHeight, anyHit = false, i;
    for (i = 0; i < pinned.length; i++) {
      if (hitsSelf(pinned[i], pinned[i].getBoundingClientRect(), vw, vh)) { pinned[i].setAttribute('data-wtm-miss', '0'); anyHit = true; }
    }
    for (i = 0; i < pinned.length; i++) {
      var pe = pinned[i], pr = pe.getBoundingClientRect(), pcs = getComputedStyle(pe);
      var gone = !document.contains(pe) || pcs.display === 'none' || pcs.visibility === 'hidden' ||
        parseFloat(pcs.opacity) < 0.05 || pr.width < 2 || pr.height < 2;
      var miss = hitsSelf(pe, pr, vw, vh) ? 0 : ((+pe.getAttribute('data-wtm-miss') || 0) + 1);
      pe.setAttribute('data-wtm-miss', String(miss));
      if (gone || (miss >= 10 && !anyHit)) {
        pe.classList.remove('wtm-fs'); pe.removeAttribute('data-wtm-clamp'); pe.removeAttribute('data-wtm-miss');
      }
    }
  }

  // 把钉住的浮层内部按旧宽度算死的层一并收窄。
  // 实测教训：光改 width 不够 —— WA 给面板写了 min-width:748px，CSS 里 min-width 优先于
  // 钉住浮层后收窄它内部：WA 的卡片常写 min-width:748px，而 CSS 里 min-width 优先于
  // max-width，钉完元素仍是 748 宽（在 403 视口上照样偏出屏幕），所以 min-width 必须清零。
  function shrinkTree(root, vw) {
    // 只清 min-width。教训：曾经顺手把"被右缘裁的子层"的 left/transform 也归零，
    // 结果联系人面板变整块白板 —— WA 的联系人列表是虚拟滚动，行靠 transform 定位，
    // transform 一清行就甩出可视区。min-width 才是真正卡住 100vw 的那一项
    //（CSS 里 min-width 优先于 max-width），别的都别碰。
    var kids = root.querySelectorAll('*');
    for (var k = 0; k < kids.length; k++) {
      var node = kids[k];
      var mw = parseFloat(getComputedStyle(node).minWidth) || 0;
      if (mw > vw) node.style.setProperty('min-width', '0', 'important');
    }
  }

  // 通用浮层钳制。WA 的确认/选择类浮层（例：「要将 1 位联系人的信息发送到…」）用固定宽度
  // 挂在 portal 里并按桌面两栏排版，单栏下会整体偏到右侧、右半边被屏幕裁掉（用户实测截图：
  // 卡片左边界在屏宽 30% 处，标题都被截断）。枚举 data-testid 太脆（WA 改版就漏，v0.5.18
  // 就是这么漏掉这个面板的），所以改成按几何判：
  //   有层级(z-index 非 auto ≥100) + 尺寸够大 + 有内容 + 被右边缘裁掉或左右留白过大
  //   + 落在视口内比例 ≥50% + 该位置画的确实是它自己 → 钉成整屏。
  function genericClamp(vw, force) {
    var vh = window.innerHeight;
    var all = document.querySelectorAll('#app div, #app span');
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      if (e.classList.contains('wtm-fs')) {
        // 已钉层里**后来才挂载**的子层（面板打开后才渲染的卡片）不会再被收窄，
        // 实测钉住后内层卡片仍是 436/748 宽 → 每隔几拍补一次 shrinkTree
        if (shrinkTick) shrinkTree(e, vw);
        continue;
      }
      // 先用 offset* 粗筛（不触发 style 计算），把绝大多数普通节点排掉
      if (e.offsetWidth < vw * 0.55 || e.offsetHeight < vh * 0.4) continue;
      var cs = getComputedStyle(e);
      // 「在浮层里」= 自己有层级，或祖先里有层级/固定定位。用户真机实测那种确认卡片
      // 自己 z-index 是 auto（层级挂在 z=800 的外层容器上），只查自己会整个漏掉。
      var z = cs.zIndex, inLayer = z !== 'auto' && +z >= 100;
      if (!inLayer && cs.position !== 'static') {
        var up = e.parentElement, hops = 0;
        while (up && hops++ < 6) {
          var ucs = getComputedStyle(up);
          if (ucs.position === 'fixed' || (ucs.zIndex !== 'auto' && +ucs.zIndex >= 100)) { inLayer = true; break; }
          up = up.parentElement;
        }
      }
      if (!inLayer) continue;
      // 强制路径（新挂载当帧）放宽 opacity：WA 的确认页是淡入的，挂载瞬间 opacity 还是 0，
      // 用 0.5 门槛会把它整个跳过 → 只能等 120ms 后的那次兜底钳，用户就看到闪一下。
      if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < (force ? 0.01 : 0.5)) continue;
      // 应用外壳不钉。实测被误钉的是 WA 主面板 `.two`（它自己 min-width:748，在窄视口里
      // 天然"溢出"，祖先 wa-web-main-screen 又带 z-index:100 → 一路判据全过）。
      // 只排 `.two` 这一层：发送确认页那种容器不是 .two，仍然能被钉。
      if (e.id === 'app' || e.classList.contains('two')) continue;
      if (e.closest('#pane-side, .conversation-panel-messages, [data-testid="conversation-panel-messages"]')) continue;
      if (e.parentElement && e.parentElement.closest('.wtm-fs[data-wtm-clamp]')) continue;
      // 里面已经钉了更内层的，就别再钉容器：实测把外层 confirm-popup 一起钉上去，
      // 结果联系人面板变成一整块白板（外层自己铺满 + shrinkTree 把内层压没了）。
      if (e.querySelector('.wtm-fs[data-wtm-clamp]')) continue;
      var r = e.getBoundingClientRect();
      if (r.width < vw * 0.55 || r.height < vh * 0.4) continue;
      var inside = Math.min(r.right, vw) - Math.max(r.left, 0);
      // 门槛只要 15%：用户那种「748 宽卡片只有 38% 落在屏内」正是被裁得最狠的情况，
      // 要求 ≥50% 反而会把它放过去。WA 停在屏外的空抽屉由「必须有内容」这道守卫排掉。
      if (inside / r.width < 0.15) continue;
      if (r.right <= vw + 4 && Math.max(r.left, 0) + Math.max(vw - r.right, 0) <= 24) continue;
      if (!(e.innerText || '').trim() && !e.querySelector('button, input, img, [role="menuitem"], [role="dialog"]')) continue;
      if (!hitsSelf(e, r, vw, vh)) continue;
      e.classList.add('wtm-fs');
      e.setAttribute('data-wtm-clamp', '1');
      shrinkTree(e, vw);
    }
  }

  // 命中测试要多点采样。教训：联系人面板左边缘被别的层盖住（x=-13 时只露 6px），
  // 只取 left+6 一个点会命中"别人"，于是整个面板被判定为不是它自己 → 该钉的没钉
  // （实测 403 视口下 chat-modal [-13,50,436,790] 漏钉）。改成在可见区里取 5 个点，
  // 任一命中自己或后代即通过。
  function hitsSelf(e, r, vw, vh) {
    var l = Math.max(r.left, 0), rw = Math.min(r.right, vw) - l;
    if (rw < 8) return false;
    var pts = [[l + rw * 0.5, r.top + r.height * 0.5], [l + Math.min(24, rw * 0.2), r.top + r.height * 0.5],
      [l + rw * 0.25, r.top + r.height * 0.25], [l + rw * 0.75, r.top + r.height * 0.75],
      [l + rw * 0.5, r.top + Math.min(40, r.height * 0.1)]];
    for (var i = 0; i < pts.length; i++) {
      var x = Math.min(Math.max(pts[i][0], 2), vw - 2), y = Math.min(Math.max(pts[i][1], 2), vh - 2);
      var hit = document.elementFromPoint(x, y);
      if (hit && (hit === e || e.contains(hit))) return true;
    }
    return false;
  }

  // ---- 底部输入条对齐原版手机 WhatsApp（v0.5.5）----
  // 原版：白色胶囊（表情 + 输入 + 回形针 + 相机）+ 胶囊外右侧绿色实心圆麦克风。
  // WA Web 是平铺一行（附加/表情/输入/麦克风）。这里只打标记（视觉在 mobile.css），
  // 外加两件事：① 注入相机按钮（Web 端 composer 没有相机入口），点击 = 开附件面板并
  // 自动点「相机」，面板里没有相机项就停在面板不误发；② 占位文案「输入消息」→「发消息」。
  // 角色识别优先用 svg <title>（ic-attach-file / wds-ic-sticker-smiley / ic-mic / ic-send），
  // aria-label 只作兜底 —— 换语言时 aria 会变，svg title 不会。
  var CAM_PATH = 'M12 15.2c1.77 0 3.2-1.43 3.2-3.2s-1.43-3.2-3.2-3.2-3.2 1.43-3.2 3.2 ' +
    '1.43 3.2 3.2 3.2zM9 2L7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2H9zm3 ' +
    '15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5z';
  var _composerAt = 0;

  function styleComposer() {
    var now = Date.now();
    if (now - _composerAt < 250) return; // 观察器很密，节流
    _composerAt = now;
    var mains = document.querySelectorAll('#main footer');
    if (!mains.length) return;
    var f = mains[mains.length - 1];
    var inp = f.querySelector('[data-testid="conversation-compose-box-input"]');
    if (!inp) return;
    // flex 行 = 同时装着图标和输入框、可见子元素 >=3 的最近祖先（实测在输入框上方 2 层）
    var row = inp;
    while (row && row !== f) {
      var rcs = getComputedStyle(row), n = 0;
      for (var i = 0; i < row.children.length; i++) if (row.children[i].getBoundingClientRect().width > 2) n++;
      if ((rcs.display === 'flex' || rcs.display === 'grid') && n >= 3) break;
      row = row.parentElement;
    }
    if (!row || row === f) return;
    if (row.getAttribute('data-wtm-compose') !== '1') row.setAttribute('data-wtm-compose', '1');

    var kids = [];
    for (var k = 0; k < row.children.length; k++) {
      var c = row.children[k];
      if (c.id === 'wtm-cam-btn') continue;
      if (c.getBoundingClientRect().width > 2) kids.push(c);
    }
    if (kids.length < 3) return;
    for (var j = 0; j < kids.length; j++) {
      var el = kids[j], key = '';
      var ti = el.querySelector('svg title');
      if (ti) key += ti.textContent;
      var btn = el.querySelector('button,[role="button"]');
      if (btn && btn.getAttribute('aria-label')) key += '|' + btn.getAttribute('aria-label');
      var role;
      if (key.indexOf('ic-mic') >= 0 || key.indexOf('ic-send') >= 0 || key.indexOf('语音') >= 0 || key.indexOf('发送') >= 0) role = 'mic';
      else if (key.indexOf('attach') >= 0 || key.indexOf('附加') >= 0) role = 'attach';
      else if (key.indexOf('smiley') >= 0 || key.indexOf('表情') >= 0) role = 'emoji';
      else if (el.contains(inp)) role = 'input';
      else role = el.getBoundingClientRect().x < 60 ? 'attach' : 'other';
      if (el.getAttribute('data-wtm-role') !== role) el.setAttribute('data-wtm-role', role);
    }

    if (!document.getElementById('wtm-cam-btn')) {
      var cam = document.createElement('div');
      cam.id = 'wtm-cam-btn';
      cam.setAttribute('role', 'button');
      cam.setAttribute('tabindex', '0');
      cam.title = '相机';
      cam.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="' + CAM_PATH + '"/></svg>';
      cam.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        var at = row.querySelector('[data-wtm-role="attach"] button, [data-wtm-role="attach"] [role="button"]');
        if (!at) return;
        at.click();
        setTimeout(function () {
          var items = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]');
          for (var m = 0; m < items.length; m++) {
            var txt = (items[m].textContent || '').trim();
            if (txt.indexOf('相机') >= 0 || /camera/i.test(txt)) { items[m].click(); return; }
          }
        }, 300);
      });
      row.appendChild(cam);
    }

    // 占位文案：Web「输入消息」/「输入要向“X”发送的消息」→ 原版「发消息」。
    // 占位节点是盖在输入框上的绝对定位层（x10l6tqk x13vifvy…），在行内但不在
    // [data-testid=conversation-compose-box-input] 里 → 必须扫整个 footer；
    // 护栏：跳过 contenteditable（用户真打的字不能被改掉）。
    var phs = f.querySelectorAll('div,span');
    for (var p = 0; p < phs.length; p++) {
      var pe = phs[p];
      if (pe.children.length) continue;
      if (pe.getAttribute('contenteditable') || pe.isContentEditable) continue;
      var tx = (pe.textContent || '').trim();
      if (tx !== '输入消息' && tx.indexOf('输入要向') !== 0) continue;
      if (tx !== '发消息') pe.textContent = '发消息';
    }
  }

  try {
    new MutationObserver(function (muts) {
      // 新挂载的大块浮层（发送确认页 / 联系人面板 / 抽屉）必须**当帧就钳**：
      // 之前只有 200ms 节流 + 600ms 兜底 poll，用户实测「点发送后先闪一小段偏心卡片
      // 再变全屏」（帧采样证实前 12 帧 ≈700ms 都是 x=124 w=500 的偏心卡）。
      // 只在大块节点时才松开节流，避免常驻聊天区更新触发全扫。
      // 注意**不能**排除 #main：实测这个确认页就挂在 #main 里面，排掉它当帧钳就永远轮不到，
      // 又会退回 200ms 节流 → 用户看到的那 200ms 偏心闪烁。
      var urgent = false;
      try {
        var vw0 = window.innerWidth, vh0 = window.innerHeight;
        for (var mi = 0; mi < muts.length && !urgent; mi++) {
          var ad = muts[mi].addedNodes;
          for (var ai = 0; ai < ad.length; ai++) {
            var an = ad[ai];
            if (!an || an.nodeType !== 1 || !an.getBoundingClientRect) continue;
            var ar = an.getBoundingClientRect();
            if (ar.width >= vw0 * 0.5 && ar.height >= vh0 * 0.3) { urgent = true; break; }
          }
        }
      } catch (x) {}
      syncLock();
      try { enhanceChrome(); } catch (x) {}
      try { enhanceMenu(); } catch (x) {}
      try { ensureCommunityMenuBtn(); } catch (x) {}
      try { fitMedia(); } catch (x) {}
      try { enhanceCamera(); } catch (x) {}
      try { styleRecorder(); } catch (x) {}
      try {
        // 附件菜单首次出现：当场强制重排，别等 300ms 节流（否则先闪一下原样卡片）
        if (!document.querySelector('[data-wtm-attach-list="1"]') && document.querySelectorAll('[role="menuitem"]').length >= 3) styleAttachMenu(true);
        else styleAttachMenu();
      } catch (x) {}
      // 轻量当帧钳：确认页/联系人面板这类容器常常"早就在 DOM 里、只换内容"
      // （confirm-popup 点发送前就存在），按"新增大节点"判出来不到 → 只能等节流，
      // 用户就看到那 3 帧偏心闪烁。这里逐 mutation 查已知浮层容器（≤6 次几何读，很便宜），
      // 命中即走一次强制全钳。
      try { kickPods(); } catch (x) {}
      try { clampOverlays(urgent); } catch (x) {}
      if (urgent) {
        // 挂载当帧钳一次可能还不够：WA 的内联宽度/布局常在下一两帧才落。
        // 补一次下一帧 + 一次 120ms 后的强制钳（都走 force，不吃 200ms 节流）。
        try { requestAnimationFrame(function () { try { clampOverlays(true); } catch (x) {} }); } catch (x) {}
        clearTimeout(urgentClampTimer);
        urgentClampTimer = setTimeout(function () { try { clampOverlays(true); } catch (x) {} }, 120);
      }
      try { styleComposer(); } catch (x) {}
    })
      .observe(document.documentElement, { childList: true, subtree: true });
  } catch (x) {}
  window.addEventListener('resize', function () { try { fitMedia(); } catch (x) {} });

  function isLockableTarget(t) {
    if (!t || !t.closest) return false;
    var el = t.closest('input, textarea, [contenteditable]');
    if (!el) return false;
    return !!(el.closest('#app'));
  }
  ['pointerdown', 'touchstart'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      if (isLockableTarget(e.target)) {
        userUnlocked = true;
        unlockEditables();
        try { window.WTNative && WTNative.allowIme(true); } catch (x) {}
      }
    }, true);
  });

  setInterval(poll, 600);
  poll();
})();
