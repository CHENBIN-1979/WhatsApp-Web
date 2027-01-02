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
      try { enhanceCamera(); fixMediaEditor(); } catch (x) {}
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
              var want = Object.assign({}, v, { facingMode: { ideal: _wtmFacing } });
              // facingMode:{ideal} 在 Android WebView 上不一定真的换设备（用户实测翻转没反应）。
              // 有设备标签时直接按目标朝向挑 deviceId 用 exact；失败再退回只带 facingMode。
              var pre = _md.enumerateDevices ? _md.enumerateDevices() : null;
              return Promise.resolve(pre).catch(function () { return []; }).then(function (devs) {
                var pick = camPickDeviceId(devs, _wtmFacing);
                var base = { audio: c.audio, video: want };
                if (!pick) return _origGUM(base);
                var w2 = Object.assign({}, want, { deviceId: { exact: pick } });
                return _origGUM({ audio: c.audio, video: w2 }).catch(function () { return _origGUM(base); });
              });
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

  // ---- 相机视频模式（v0.5.23）----
  // 之前注入的「视频 / 照片 / 视频留言」模式条只是装饰文字，点着没反应（用户反馈）。
  // 现在：点「视频」切模式 → 快门键变成录制键（MediaRecorder 录 WA 正在用的那条流）
  // → 再点停止 → 用 WA 自己的文件输入把录好的视频送进预览页（用户再点发送）。
  var _wtmCamMode = 'photo', _wtmCamDlg = null, _wtmCamAnc = null;

  function camPickVideo() {
    var vs = document.querySelectorAll('video'), best = null;
    for (var k = 0; k < vs.length; k++) {
      var rr = vs[k].getBoundingClientRect();
      if (rr.width > 120 && rr.height > 120) { best = vs[k]; break; }
    }
    return best;
  }

  // 按设备标签（"camera2 0, facing back" / "… facing front"）挑出目标朝向的 deviceId
  function camPickDeviceId(devs, facing) {
    var pick = null;
    (devs || []).forEach(function (d) {
      if (!d || d.kind !== 'videoinput' || !d.deviceId) return;
      var lb = (d.label || '').toLowerCase();
      var front = lb.indexOf('front') >= 0 || lb.indexOf('user') >= 0 || lb.indexOf('前') >= 0;
      var back = lb.indexOf('back') >= 0 || lb.indexOf('rear') >= 0 || lb.indexOf('environment') >= 0 || lb.indexOf('后') >= 0;
      if (facing === 'user' && front) pick = d.deviceId;
      else if (facing === 'environment' && back) pick = d.deviceId;
    });
    // 标签认不出朝向时（个别 WebView 给空 label）：两台摄像头就取不是当前那个
    if (!pick) {
      var cur = '';
      try {
        var vs = document.querySelectorAll('video');
        for (var i = 0; i < vs.length; i++) {
          var s = vs[i].srcObject; if (!s) continue;
          var t = s.getVideoTracks && s.getVideoTracks()[0];
          var st = t && t.getSettings ? t.getSettings() : null;
          if (st && st.deviceId) { cur = st.deviceId; break; }
        }
      } catch (x) {}
      var list = (devs || []).filter(function (d) { return d && d.kind === 'videoinput' && d.deviceId; });
      if (cur && list.length >= 2) {
        var others = list.filter(function (d) { return d.deviceId !== cur; });
        if (others.length === 1) pick = others[0].deviceId;
      }
    }
    return pick;
  }

  // 相机界面上的短提示（翻转结果是成功还是失败，让用户一眼能看到并回报）
  function camToast(msg) {
    var t = document.getElementById('wtm-cam-toast');
    if (!t) { t = document.createElement('div'); t.id = 'wtm-cam-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(t.__wtmH);
    t.__wtmH = setTimeout(function () { t.style.display = 'none'; }, 2600);
  }

  // 录像：WebCodecs 编 H.264 + mp4-muxer 封成 mp4。
  // 为什么不用 MediaRecorder：WebView 的 MediaRecorder 只能录 webm，而 WA 的发送白名单里
  // 视频只有 video/mp4 / video/3gpp（它脚本里那张 msgType 表），webm 会被
  // 「不支持你尝试添加的 1 个文件」拒收；而且它按魔数嗅探，改 File.type 也骗不过去。
  // WebCodecs 的 avc1 编码器在这个 WebView 里可用（VideoEncoder.isConfigSupported avc1 ✓）。
  var _wtmMp4 = null;

  // 先用 1 帧试一下哪个编码器真的能用：模拟器（redroid）没有 H.264 编码器 ——
  // isConfigSupported 说 true，但 configure 后立刻 closed +「Encoding error」。
  // 真机一般有硬件 H.264，所以先试 avc1，失败退回 vp9（mp4-muxer 两种都支持）。
  function camProbeCodec() {
    return new Promise(function (resolve) {
      var cands = [{ c: 'avc1.42001f', m: 'avc' }, { c: 'vp09.00.10.08', m: 'vp9' }];
      var i = 0;
      function next() {
        if (i >= cands.length) { resolve(null); return; }
        var cand = cands[i++], settled = false;
        function finish(ok) {
          if (settled) return;
          settled = true;
          if (ok) { resolve(cand); return; }
          next();
        }
        try {
          var cv = document.createElement('canvas'); cv.width = 320; cv.height = 240;
          cv.getContext('2d').fillRect(0, 0, 320, 240);
          var ok = false, failed = false;
          var e = new VideoEncoder({
            output: function () { ok = true; },
            error: function () { failed = true; finish(false); }
          });
          e.configure({ codec: cand.c, width: 320, height: 240, bitrate: 800000, framerate: 24 });
          var fr = new VideoFrame(cv, { timestamp: 0 });
          e.encode(fr); fr.close();
          e.flush().then(function () {
            try { e.close(); } catch (x) {}
            if (ok && !failed) finish(true);
          }).catch(function () { try { e.close(); } catch (x) {} });
          setTimeout(function () { try { e.close(); } catch (x) {} if (!ok || failed) finish(false); }, 1200);
        } catch (x) { finish(false); }
      }
      next();
    });
  }

  /* 录像产物优先级（v0.5.33）：用户真机实测 WebCodecs 探到编码器、但第一帧 encode 就抛，
     停止时弹「没录到画面」。Android WebView 更稳的路是 MediaRecorder 直出 MP4/H.264
     （走 MediaCodec 硬编、自带麦克风，产物魔数是 ftyp，正好在 WA 的白名单里）。
     ① MediaRecorder+MP4  ② WebCodecs+mp4-muxer  ③ MediaRecorder+webm（补 Duration） */
  function camRecorderType() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return { mp4: '', webm: '' };
    function pick(ts) { for (var i = 0; i < ts.length; i++) { try { if (MediaRecorder.isTypeSupported(ts[i])) return ts[i]; } catch (x) {} } return ''; }
    return {
      mp4: pick(['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4']),
      webm: pick(['video/webm;codecs=vp8', 'video/webm'])
    };
  }

  function camBeginRecMR(v, mt) {
    var vt = null;
    try { vt = v.srcObject.getVideoTracks()[0] || null; } catch (x) {}
    if (!vt) { camlog('MR: no video track'); camToast('没拿到相机画面，请重开相机'); return; }
    var go = function (at) {
      var st = null;
      try { st = at ? new MediaStream([vt, at]) : new MediaStream([vt]); }
      catch (x) { camlog('MR stream err ' + (x && x.message)); camToast('录像启动失败：' + (x && x.message)); return; }
      var rec = null, chunks = [];
      try { rec = new MediaRecorder(st, { mimeType: mt, videoBitsPerSecond: 2500000 }); }
      catch (x) {
        camlog('MR ctor err ' + (x && x.message));
        try { rec = new MediaRecorder(st); }
        catch (y) { camlog('MR plain err ' + (y && y.message)); camToast('录像启动失败：' + (x && x.message)); return; }
      }
      var kill = function () { try { if (at) at.stop(); } catch (x) {} };
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onerror = function (e) { camlog('MR rec err ' + ((e && e.error && (e.error.name || e.error.message)) || 'x')); };
      rec.onstop = function () {
        kill();
        var M = _wtmMp4; _wtmMp4 = null;
        if (M && M.timer) { try { clearInterval(M.timer); } catch (x) {} }
        camTimerHide();
        document.documentElement.classList.remove('wtm-cam-rec');
        var ty = '';
        try { ty = (rec.mimeType || mt).split(';')[0]; } catch (x) { ty = 'video/mp4'; }
        camFinishMR(new Blob(chunks, { type: ty }), M ? (performance.now() - M.t0) : 0);
      };
      try { rec.start(250); }
      catch (x) { kill(); camlog('MR start err ' + (x && x.message)); camToast('录像启动失败：' + (x && x.message)); return; }
      _wtmMp4 = { mr: rec, t0: performance.now(), st: st, timer: setInterval(camTimerTick, 250) };
      document.documentElement.classList.add('wtm-cam-rec');
      camTimerShow();
      camlog('MR start ' + mt);
    };
    // 顺带录麦克风；拿不到（权限/被占）就只录画面，且最多等 1.5s，别把快门卡住
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      var done = false;
      var to = setTimeout(function () { if (!done) { done = true; go(null); } }, 1500);
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (as) {
        if (done) { try { as.getTracks().forEach(function (t) { t.stop(); }); } catch (x) {} return; }
        done = true; clearTimeout(to); go((as.getAudioTracks && as.getAudioTracks()[0]) || null);
      }, function () { if (done) return; done = true; clearTimeout(to); go(null); });
    } else go(null);
  }

  function camFinishMR(blob, dur) {
    if (!blob || blob.size < 2048) { camlog('MR too small ' + (blob && blob.size)); camToast('没录到画面，请再试一次'); return; }
    camToast('正在发送视频…');
    var send = function (b, ext, mime) { camSendFile(new File([b], 'video.' + ext, { type: mime })); };
    blob.slice(0, 12).arrayBuffer().then(function (ab) {
      var u = new Uint8Array(ab);
      var mp4 = u[4] === 0x66 && u[5] === 0x74 && u[6] === 0x79 && u[7] === 0x70;
      var webm = u[0] === 0x1a && u[1] === 0x45 && u[2] === 0xdf && u[3] === 0xa3;
      camlog('MR blob=' + blob.size + ' mp4=' + mp4 + ' webm=' + webm + ' dur=' + Math.round(dur));
      if (webm) {
        // webm 的 Duration 是 Infinity，WA 与播放器都不认 → 补上再发
        if (window.ysFixWebmDuration && dur > 0) {
          window.ysFixWebmDuration(blob, Math.round(dur)).then(function (b2) { send(b2, 'webm', 'video/webm'); },
            function () { send(blob, 'webm', 'video/webm'); });
          return;
        }
        send(blob, 'webm', 'video/webm'); return;
      }
      send(blob, 'mp4', 'video/mp4');
    }, function () { send(blob, 'mp4', 'video/mp4'); });
  }

  function camStartRec() {
    var v = camPickVideo();
    if (!v || !v.srcObject) { camlog('rec: no video'); camToast('没拿到相机画面，请重开相机'); return; }
    var t = camRecorderType();
    camlog('rec paths mp4=' + (t.mp4 || '-') + ' webm=' + (t.webm || '-') + ' webcodecs=' + !!window.VideoEncoder);
    if (t.mp4) { camBeginRecMR(v, t.mp4); return; }
    if (window.VideoEncoder && window.Mp4Muxer) {
      camToast('准备录像…');
      camProbeCodec().then(function (cand) {
        if (!cand) {
          camlog('no webcodecs codec');
          if (t.webm) { camBeginRecMR(v, t.webm); return; }
          camToast('这台设备不支持录制视频'); return;
        }
        camlog('codec ' + cand.c);
        camBeginRec(v, cand);
      });
      return;
    }
    if (t.webm) { camBeginRecMR(v, t.webm); return; }
    camlog('no recorder path'); camToast('这台设备不支持录制视频');
  }

  /* 录制计时（原版那颗红色 00:02 药丸）：用户实测「录像没有效果且没有录制时间」，
     既没有可见反馈也没有秒数，失败时还静默 → 一律给提示 */
  function camTimerShow() {
    var e = document.getElementById('wtm-cam-timer');
    if (!e) { e = document.createElement('div'); e.id = 'wtm-cam-timer'; document.body.appendChild(e); }
    e.textContent = '0:00'; e.style.display = 'block';
  }
  function camTimerHide() { var e = document.getElementById('wtm-cam-timer'); if (e) e.style.display = 'none'; }
  function camTimerTick() {
    var e = document.getElementById('wtm-cam-timer');
    if (!e || e.style.display === 'none' || !_wtmMp4) return;
    var sec = Math.floor((performance.now() - _wtmMp4.t0) / 1000);
    var txt = Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2);
    if (e.textContent !== txt) e.textContent = txt;
  }
  function camBeginRec(v, cand) {
    try {
      var st = v.srcObject.getVideoTracks()[0];
      var s0 = (st && st.getSettings) ? st.getSettings() : {};
      var w = ((s0.width || v.videoWidth || 480) | 0) & ~1;
      var h = ((s0.height || v.videoHeight || 360) | 0) & ~1;
      if (w < 16 || h < 16) { w = 320; h = 240; }
      var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      var cx = cv.getContext('2d');
      var target = new Mp4Muxer.ArrayBufferTarget();
      var muxer = new Mp4Muxer.Muxer({ target: target, video: { codec: cand.m, width: w, height: h }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
      var M = { n: 0, out: 0, w: w, h: h, t0: performance.now(), enc: null, timer: 0, muxer: muxer, target: target };
      var enc = new VideoEncoder({
        output: function (chunk, meta) { M.out++; try { muxer.addVideoChunk(chunk, meta); } catch (e) { camlog('mux err ' + (e && e.message)); } },
        error: function (e) { M.ferr = 'enc:' + ((e && (e.name || e.message)) || 'x'); camlog('enc err ' + (e && e.message)); }
      });
      enc.configure({ codec: cand.c, width: w, height: h, bitrate: 1500000, framerate: 24 });
      M.enc = enc;
      M.timer = setInterval(function () {
        try {
          if (v.readyState < 2) return;
          cx.drawImage(v, 0, 0, w, h);
          var ts = Math.round((performance.now() - M.t0) * 1000);
          var fr = new VideoFrame(cv, { timestamp: ts });
          M.n++; camTimerTick();
          // 帧数按「已取到画面」计，encode 抛错单独记：否则编码器一挂 M.n 永远 0，
          // 用户只看到「没录到画面」，查不到是编码环节坏（真机就是这样误判过）
          try { enc.encode(fr, { keyFrame: (M.n % 24) === 0 }); }
          catch (e2) { M.ferr = 'encode:' + ((e2 && (e2.name || e2.message)) || 'x'); camlog('frame encode err ' + (e2 && e2.message)); }
          try { fr.close(); } catch (x) {}
        } catch (e) { if (!M.ferr) M.ferr = 'frame:' + ((e && (e.name || e.message)) || 'x'); }
      }, 42);
      _wtmMp4 = M;
      document.documentElement.classList.add('wtm-cam-rec');
      camTimerShow();
    } catch (e) { camlog('start err ' + (e && e.message)); document.documentElement.classList.remove('wtm-cam-rec'); camTimerHide(); camToast('录像启动失败：' + (e && e.message)); }
  }

  function camStopRec() {
    var M = _wtmMp4;
    if (!M) return;
    if (M.mr) {
      // MediaRecorder 路径：blob 要等 onstop 才完整，收尾在 onstop 里做
      try { if (M.mr.state !== 'inactive') M.mr.stop(); }
      catch (x) {
        _wtmMp4 = null;
        try { clearInterval(M.timer); } catch (x2) {}
        camTimerHide();
        document.documentElement.classList.remove('wtm-cam-rec');
        camlog('MR stop err ' + (x && x.message)); camToast('录像停止失败：' + (x && x.message));
      }
      return;
    }
    _wtmMp4 = null;
    clearInterval(M.timer);
    camTimerHide();
    document.documentElement.classList.remove('wtm-cam-rec');
    if (M.n < 3) { camlog('too few frames ' + M.n + ' ferr=' + (M.ferr || '-')); camToast('没录到画面' + (M.ferr ? '（' + M.ferr + '）' : '') + '，请再试一次'); return; }
    if (!M.out) { camlog('no encoded chunk; ferr=' + (M.ferr || '-')); camToast('编码器没有输出' + (M.ferr ? '（' + M.ferr + '）' : '') + '，请再试一次'); return; }
    camToast('正在发送视频…');
    try {
      M.enc.flush().then(function () {
        try {
          M.muxer.finalize();
          var blob = new Blob([M.target.buffer], { type: 'video/mp4' });
          camlog('mp4 blob=' + blob.size + ' frames=' + M.n);
          camSendFile(new File([blob], 'video.mp4', { type: 'video/mp4' }));
        } catch (e) { camlog('finalize err ' + (e && e.message)); }
      }).catch(function (e) { camlog('flush err ' + (e && e.message)); });
    } catch (e) { camlog('stop err ' + (e && e.message)); }
  }

  // 把录好的文件送进 WA：WA 的附件流程是「点菜单项 → WA 自己 input.click() 开系统选择器」。
  // 我们在点击期间把 HTMLInputElement.prototype.click 拦下来拿到那个 input，然后直接
  // 塞 File 并派发 change（等价于用户选了这个文件），WA 就会打开视频预览页。
  function camlog(s) { var a = window.__camlog = window.__camlog || []; a.push(Math.round(performance.now()) + ':' + String(s).slice(0, 120)); if (a.length > 80) a.shift(); }

  function camSendFile(file) {
    var h = document.querySelector('[data-wtm-cam] header button');
    camlog('sendFile size=' + file.size + ' close=' + !!h);
    if (h) h.click();
    setTimeout(function () {
      var at = document.querySelector('#main footer [data-wtm-role="attach"] button, #main footer [data-wtm-role="attach"] [role="button"]');
      camlog('attach=' + !!at);
      if (!at) return;
      document.documentElement.classList.add('wtm-campending');
      window.__wtmCaptureInput = true;
      window.__wtmCapturedInput = null;
      at.click();
      var tries = 0;
      var iv = setInterval(function () {
        tries++;
        var items = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]');
        for (var m = 0; m < items.length; m++) {
          var txt = (items[m].textContent || '');
          if (txt.indexOf('照片') >= 0 || /photo/i.test(txt)) {
            clearInterval(iv);
            camlog('item clicked');
            items[m].click();
            setTimeout(function () {
              var inp = window.__wtmCapturedInput;
              camlog('captured=' + !!inp + ' accept=' + ((inp && inp.accept) || '').slice(0, 30) + ' inputs=' + document.querySelectorAll('input[type=file]').length);
              window.__wtmCaptureInput = false;
              window.__wtmCapturedInput = null;
              document.documentElement.classList.remove('wtm-campending');
              if (!inp) return;
              try {
                var dt = new DataTransfer();
                dt.items.add(file);
                inp.files = dt.files;
                window.__wtmLastVid = file;
                inp.dispatchEvent(new Event('change', { bubbles: true }));
                camlog('dispatched files=' + inp.files.length + ' type=' + (inp.files[0] && inp.files[0].type) + ' size=' + (inp.files[0] && inp.files[0].size));
              } catch (x) {}
            }, 260);
            return;
          }
        }
        if (tries > 40) {
          clearInterval(iv);
          window.__wtmCaptureInput = false;
          window.__wtmCapturedInput = null;
          document.documentElement.classList.remove('wtm-campending');
        }
      }, 30);
    }, 420);
  }

  try {
    if (!HTMLInputElement.prototype.__wtmClickPatched) {
      var _origIClick = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function () {
        if (this.type === 'file' && window.__wtmCaptureInput) { window.__wtmCapturedInput = this; return; }
        return _origIClick.apply(this, arguments);
      };
      HTMLInputElement.prototype.__wtmClickPatched = true;
    }
  } catch (x) {}

  try {
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.closest || !t.closest('[data-wtm-cam-shutter]')) return;
      if (_wtmCamMode === 'photo') return;    // 照片模式仍走 WA 自己的快门
      ev.preventDefault(); ev.stopPropagation();
      if (_wtmMp4) camStopRec(); else camStartRec();
    }, true);
  } catch (x) {}

  /* 拍照后的媒体编辑页：WA Web 按桌面排，手机上坏三处（v0.5.32 实测）
     1) 根容器纯白底 → 图片四周一大片白（原版是深色全屏）
     2) 它自己的「关闭」在 display:none 的 header 里（实测 0x0）→ 关不掉
     3) 顶部工具栏横排到 x=459 > 视口 403 → 右端图标看不见
     做法：给根容器打 wtm-mediaedit（CSS 改深色）+ 注入一颗能用的 ✕ + 工具栏标成可横向滑。 */
  function fixMediaEditor() {
    var ec = document.querySelector('[data-testid="media-editor-canvas"]');
    var mc = document.getElementById('wtm-media-close');
    if (!ec) {
      if (mc) mc.remove();
      if (document.documentElement.classList.contains('wtm-mediaopen')) document.documentElement.classList.remove('wtm-mediaopen');
      return;
    }
    var root = ec, hops = 0;
    while (hops++ < 8 && root.parentElement) {
      root = root.parentElement;
      var rr = root.getBoundingClientRect();
      if (rr.width >= window.innerWidth * 0.9 && rr.height >= window.innerHeight * 0.9) break;
    }
    // 上面那层往往只到「编辑区」，白底其实在更外层的容器里（实测白层 0,0 403x832 是根的祖先）。
    // 再往上取最后一个仍像编辑容器的祖先：宽 >=90% 视口、高 >=60% 视口、且不含聊天列表 #pane-side。
    var top = root, pa = root.parentElement, hop2 = 0;
    while (pa && pa !== document.body && hop2++ < 10) {
      var pr = pa.getBoundingClientRect();
      if (pr.width >= window.innerWidth * 0.9 && pr.height >= window.innerHeight * 0.6 &&
          !(pa.querySelector && pa.querySelector('#pane-side'))) { top = pa; pa = pa.parentElement; }
      else break;
    }
    root = top;
    if (!root || !root.classList) root = document.body;
    if (!root.classList.contains('wtm-mediaedit')) root.classList.add('wtm-mediaedit');
    // 编辑页容器实测从 y=64 起、只到 832（视口 896）→ 屏幕底部露出两条聊天气泡（用户截图）。
    // 钉成真全屏，并补发一次 resize 让 WA 重算图片与底栏尺寸。
    if (!root.classList.contains('wtm-mediafull')) {
      root.classList.add('wtm-mediafull');
      setTimeout(function () { try { window.dispatchEvent(new Event('resize')); } catch (x) {} }, 80);
    }
    // 编辑页容器实测只有 402 宽且从 x=1 起（视口 403），右边露一条页面底色 → 打开期间把 body 压成深色
    if (!document.documentElement.classList.contains('wtm-mediaopen')) document.documentElement.classList.add('wtm-mediaopen');
    // 只染根容器没用：WA 在里面还铺了一层纯白 DIV（实测 0,108 403x724 bg=rgb(255,255,255)）
    // → 子树里所有近白色块一起标记，由 CSS 统一改深色（原版编辑页是深色全屏）
    var kids = root.querySelectorAll('div, section, header, footer');
    for (var w = 0; w < kids.length && w < 500; w++) {
      var el = kids[w], rr = el.getBoundingClientRect();
      if (rr.width < 40 || rr.height < 18) continue;
      if (getComputedStyle(el).backgroundColor === 'rgb(255, 255, 255)' && !el.hasAttribute('data-wtm-mdark')) el.setAttribute('data-wtm-mdark', '1');
    }
    // WA 自己有可见的「关闭」时不重复注入
    var vis = false, clos = document.querySelectorAll('button[aria-label="关闭"]');
    for (var i = 0; i < clos.length; i++) { if (clos[i].getBoundingClientRect().width > 0) { vis = true; break; } }
    if (vis) { if (mc) mc.remove(); }
    else if (!mc) {
      var btn = document.createElement('button');
      btn.id = 'wtm-media-close'; btn.type = 'button'; btn.textContent = '✕';
      btn.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        var c2 = document.querySelectorAll('button[aria-label="关闭"]');
        if (c2.length) { c2[c2.length - 1].click(); return; }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      });
      root.appendChild(btn);
    }
    var crop = null, bs = document.querySelectorAll('button[aria-label]');
    for (var j = 0; j < bs.length; j++) {
      var lb = bs[j].getAttribute('aria-label') || '';
      if (lb.indexOf('裁切') >= 0 || lb.indexOf('筛选') >= 0) { crop = bs[j]; break; }
    }
    if (crop && crop.parentElement && !crop.parentElement.hasAttribute('data-wtm-mtool')) crop.parentElement.setAttribute('data-wtm-mtool', '1');
  }

  function enhanceCamera() {
    // 找可见的相机预览 <video>（WA 的拍照界面）
    var vid = null, vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var r = vids[i].getBoundingClientRect();
      if (r.width > 120 && r.height > 120) { vid = vids[i]; break; }
    }
    var OURS = ['wtm-flip-btn', 'wtm-cam-close', 'wtm-cam-torch', 'wtm-cam-gallery', 'wtm-cam-modes'];
    if (!vid) {
      // 相机已关闭：录制中（WebCodecs 那路）直接停掉丢弃，状态复位
      if (_wtmMp4) { clearInterval(_wtmMp4.timer); try { _wtmMp4.enc.close(); } catch (x) {} _wtmMp4 = null; }
      if (document.documentElement.classList.contains('wtm-cam-rec')) document.documentElement.classList.remove('wtm-cam-rec');
      _wtmCamMode = 'photo';
      // 相机弹窗（常常挂在 WA 的 confirm-popup 弹窗容器里）被我们的钳制钉成了整屏：
      // 关相机后如果不马上摘掉，那块 100vw 的米白底会盖住界面，要等 unpinStale 慢慢超时
      // （用户实测：点 ✕ 关相机后「出现全面白色，要等一会儿才回到聊天框」）。
      if (_wtmCamDlg) {
        var up2 = _wtmCamDlg, hops2 = 0;
        while (up2 && hops2++ < 8) {
          if (up2.classList && up2.classList.contains('wtm-fs')) {
            up2.classList.remove('wtm-fs'); up2.removeAttribute('data-wtm-clamp'); up2.removeAttribute('data-wtm-miss');
          }
          up2 = up2.parentElement;
        }
        _wtmCamDlg = null;
      }
      if (_wtmCamAnc) {
        for (var ai = 0; ai < _wtmCamAnc.length; ai++) {
          var ae = _wtmCamAnc[ai];
          if (ae && ae.classList && ae.classList.contains('wtm-fs')) {
            ae.classList.remove('wtm-fs'); ae.removeAttribute('data-wtm-clamp'); ae.removeAttribute('data-wtm-miss');
          }
        }
        _wtmCamAnc = null;
      }
      for (var z = 0; z < OURS.length; z++) { var o = document.getElementById(OURS[z]); if (o) o.remove(); }
      // 拍完照 WA 把预览换成媒体编辑页，但它那条底部控件栏（实测 0,621 403x210）不会跟着消失，
      // 正好压在编辑页的「添加配文」+ 发送键上 → 用户点发送没反应（v0.5.32 实测根因）。
      // 同时摘掉 data-wtm-cam：否则我们给相机写的 100vw 黑底/层级规则还挂在这层容器上。
      var stale = document.querySelectorAll('[data-wtm-cam-bar]');
      for (var si = 0; si < stale.length; si++) stale[si].setAttribute('data-wtm-cam-stale', '1');
      var cams = document.querySelectorAll('[data-wtm-cam]');
      for (var ci = 0; ci < cams.length; ci++) {
        var vs = cams[ci].querySelectorAll('video'), live = false;
        for (var vi = 0; vi < vs.length; vi++) { var vr = vs[vi].getBoundingClientRect(); if (vr.width > 120 && vr.height > 120) { live = true; break; } }
        if (!live) cams[ci].removeAttribute('data-wtm-cam');
      }
      camTimerHide();
      return;
    }
    // 相机弹窗 = 从 video 往上第一个含标题(h1..h6)的祖先（实测 = 那个 absolute 的「拍照」弹窗）
    var dlg = null, p = vid;
    while (p && p !== document.body) {
      if (p.querySelector && p.querySelector('h1,h2,h3,h4,h5,h6')) { dlg = p; break; }
      p = p.parentElement;
    }
    if (dlg) {
      _wtmCamDlg = dlg;
      // 顺手把祖先链记下来：相机弹窗被 WA 卸载后 parentElement 是 null，那时再往上找就晚了。
      // 关相机时要把这些祖先上的 wtm-fs 立刻摘掉（否则留一片 100vw 米白盖住界面）。
      _wtmCamAnc = [];
      var ua = dlg.parentElement, ha = 0;
      while (ua && ha++ < 8) { _wtmCamAnc.push(ua); ua = ua.parentElement; }
      if (dlg.getAttribute('data-wtm-cam') !== '1') dlg.setAttribute('data-wtm-cam', '1');
      // 重开相机时 WA 会复用同一批 DOM，上一轮标的「残留条」要恢复显示
      var rev = dlg.querySelectorAll('[data-wtm-cam-stale]');
      for (var ri = 0; ri < rev.length; ri++) rev[ri].removeAttribute('data-wtm-cam-stale');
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
          document.documentElement.classList.add('wtm-campending');
          if (at) at.click();
          setTimeout(function () {
            var items = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]');
            for (var m = 0; m < items.length; m++) {
              var tx = (items[m].textContent || '').trim();
              if (tx.indexOf('照片') >= 0 || /photos/i.test(tx)) {
                items[m].click();
                setTimeout(function () { document.documentElement.classList.remove('wtm-campending'); }, 450);
                return;
              }
            }
            document.documentElement.classList.remove('wtm-campending');
          }, 300);
        }, 250);
      });
      document.body.appendChild(gb);
    }

    // ---- 底部黑条：原版「视频 / 照片 / 视频留言」，照片是选中态 ----
    var mdEl = document.getElementById('wtm-cam-modes');
    if (!mdEl) {
      mdEl = document.createElement('div');
      mdEl.id = 'wtm-cam-modes';
      mdEl.innerHTML = '<span data-mode="video">视频</span><span class="on" data-mode="photo">照片</span><span data-mode="note">视频留言</span>';
      document.body.appendChild(mdEl);
    }
    // 模式条要能点：点「视频」切录像模式，点「照片」切回拍照（v0.5.23 之前只是装饰文字）
    if (mdEl.getAttribute('data-wtm-bound') !== '1') {
      mdEl.setAttribute('data-wtm-bound', '1');
      mdEl.addEventListener('click', function (e) {
        var t = e.target;
        while (t && t !== mdEl && !(t.getAttribute && t.getAttribute('data-mode'))) t = t.parentElement;
        if (!t || t === mdEl) return;
        e.preventDefault(); e.stopPropagation();
        var m = t.getAttribute('data-mode');
        _wtmCamMode = (m === 'photo') ? 'photo' : 'video';
        if (_wtmCamMode === 'photo' && _wtmMp4) camStopRec();
        for (var ii = 0; ii < mdEl.children.length; ii++) mdEl.children[ii].classList.toggle('on', mdEl.children[ii] === t);
      });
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
        var v = camPickVideo();
        var cur = '';
        try { var t0 = v && v.srcObject ? v.srcObject.getVideoTracks()[0] : null; cur = (t0 && t0.getSettings && t0.getSettings().facingMode) || ''; } catch (x) {}
        var target = cur === 'user' ? 'environment' : cur === 'environment' ? 'user' : (_wtmFacing === 'user' ? 'environment' : 'user');
        _wtmFacing = target;
        camToast('切换到' + (target === 'user' ? '前置' : '后置') + '摄像头…');
        // 上一版是在原 <video> 上自己换 srcObject（先 stop 旧轨道再 getUM）：Android 上同一个
        // 摄像头立刻重开经常失败，而且 WA 组件会把 srcObject 重置回去 → 用户实测“翻转没反应”。
        // 改成：关掉 WA 的相机弹窗再重新打开 —— WA 会重新 getUM，wrapper 按新的 _wtmFacing
        // 注入 deviceId 精确选设备（走已经能进相机的同一条路）。
        // v0.5.29：关→开之间会露出聊天界面（用户反馈闪现聊天框 + 有延迟）→ 盖一层黑幕
        // （#wtm-cam-cover，z=1650 在相机 UI 之上、toast 之下），并且不再固定等 450ms，
        // 而是 60ms 轮询等旧弹窗消失就立刻重开；新画面（video readyState>=2）出来才撤幕。
        var cover = document.getElementById('wtm-cam-cover');
        if (!cover) { cover = document.createElement('div'); cover.id = 'wtm-cam-cover'; document.body.appendChild(cover); }
        cover.style.display = 'block';
        var hb = document.querySelector('[data-wtm-cam] header button') || document.querySelector('[data-wtm-cam] [role="button"]');
        if (hb) { try { hb.click(); } catch (x) {} } else camToast('找不到相机关闭键');
        var tStart = Date.now(), reopened = false;
        var iv = setInterval(function () {
          var dialogOpen = !!document.querySelector('[data-wtm-cam]');
          if (!reopened) {
            if (dialogOpen && Date.now() - tStart < 260) return;   // 刚点关闭键，给弹窗一点时间卸载
            reopened = true;
            var cb = document.getElementById('wtm-cam-btn');
            if (cb) { cb.click(); return; }
            // 不在会话页 / 没注入相机键时：直接走附件菜单 → 相机（和相机键同一个流程）
            var at = document.querySelector('#main footer [data-wtm-role="attach"] button, #main footer [data-wtm-role="attach"] [role="button"]');
            if (!at) { clearInterval(iv); cover.style.display = 'none'; camToast('找不到相机键'); return; }
            document.documentElement.classList.add('wtm-campending');
            at.click();
            var tries = 0;
            var iv2 = setInterval(function () {
              tries++;
              var items = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]');
              for (var m = 0; m < items.length; m++) {
                var tx = (items[m].textContent || '').trim();
                if (tx.indexOf('相机') >= 0 || /camera/i.test(tx)) {
                  clearInterval(iv2);
                  items[m].click();
                  setTimeout(function () { document.documentElement.classList.remove('wtm-campending'); }, 450);
                  return;
                }
              }
              if (tries > 40) { clearInterval(iv2); document.documentElement.classList.remove('wtm-campending'); }
            }, 30);
            return;
          }
          // 已重开：等新相机画面回来（video 有尺寸且已出帧）再撤遮罩
          var vv = camPickVideo();
          var ready = !!(vv && vv.readyState >= 2 && vv.videoWidth > 0);
          if (ready || Date.now() - tStart > 4500) {
            clearInterval(iv);
            cover.style.display = 'none';
            try {
              var tt = vv && vv.srcObject ? vv.srcObject.getVideoTracks()[0] : null;
              var st = (tt && tt.getSettings) ? tt.getSettings() : {};
              camToast('当前: ' + (st.facingMode || '未知') + (vv ? '' : ' (相机没打开)'));
            } catch (x) {}
          }
        }, 60);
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
      // 里面装着相机界面（[data-wtm-cam]）的容器不要钉：相机界面关掉后这块 100vw 的
      // .wtm-fs 米白底会盖住界面，造成「点 ✕ 后一片白，要等一会儿才回聊天框」。
      if (e.getAttribute('data-wtm-cam') === '1' || e.querySelector('[data-wtm-cam]')) continue;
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
      // 装着相机界面的容器不钉（同 kickPods 里的理由：关相机后会留一片米白盖住界面）
      if (e.getAttribute('data-wtm-cam') === '1' || e.querySelector('[data-wtm-cam]')) continue;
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
        // 点相机键只能借道 WA 的附件菜单：先弹菜单再点「相机」。
        // 期间菜单会在屏上露 300ms（用户实测「先跳出回形针的卡片，而不是直接进相机」）。
        // → 这段时间把附件卡片整个藏掉（html.wtm-campending），点完再摘掉标记。
        document.documentElement.classList.add('wtm-campending');
        at.click();
        var tries = 0;
        var iv = setInterval(function () {
          tries++;
          var items = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]');
          for (var m = 0; m < items.length; m++) {
            var txt = (items[m].textContent || '').trim();
            if (txt.indexOf('相机') >= 0 || /camera/i.test(txt)) {
              clearInterval(iv);
              items[m].click();
              setTimeout(function () { document.documentElement.classList.remove('wtm-campending'); }, 450);
              return;
            }
          }
          if (tries > 40) { clearInterval(iv); document.documentElement.classList.remove('wtm-campending'); }
        }, 30);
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
      try { enhanceCamera(); fixMediaEditor(); } catch (x) {}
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

/* ==== fix-webm-duration v1.0.6（MIT）补 webm 的 duration 元数据：MediaRecorder 录出的
   webm 没有 Duration，WA 会以「不支持你尝试添加的 1 个文件」拒收。暴露 window.ysFixWebmDuration(blob, ms) ==== */
(function (name, definition) {
    // 原版优先走 AMD define —— WA 页面里正好有 define，结果它注册成模块、window 上什么都没挂
    //（实测 window.ysFixWebmDuration === undefined）。改成无条件挂 window。
    try { window.ysFixWebmDuration = definition(); } catch (e) {}
})('fix-webm-duration', function () {
    /*
     * This is the list of possible WEBM file sections by their IDs.
     * Possible types: Container, Binary, Uint, Int, String, Float, Date
     */
    var sections = {
        0xa45dfa3: { name: 'EBML', type: 'Container' },
        0x286: { name: 'EBMLVersion', type: 'Uint' },
        0x2f7: { name: 'EBMLReadVersion', type: 'Uint' },
        0x2f2: { name: 'EBMLMaxIDLength', type: 'Uint' },
        0x2f3: { name: 'EBMLMaxSizeLength', type: 'Uint' },
        0x282: { name: 'DocType', type: 'String' },
        0x287: { name: 'DocTypeVersion', type: 'Uint' },
        0x285: { name: 'DocTypeReadVersion', type: 'Uint' },
        0x6c: { name: 'Void', type: 'Binary' },
        0x3f: { name: 'CRC-32', type: 'Binary' },
        0xb538667: { name: 'SignatureSlot', type: 'Container' },
        0x3e8a: { name: 'SignatureAlgo', type: 'Uint' },
        0x3e9a: { name: 'SignatureHash', type: 'Uint' },
        0x3ea5: { name: 'SignaturePublicKey', type: 'Binary' },
        0x3eb5: { name: 'Signature', type: 'Binary' },
        0x3e5b: { name: 'SignatureElements', type: 'Container' },
        0x3e7b: { name: 'SignatureElementList', type: 'Container' },
        0x2532: { name: 'SignedElement', type: 'Binary' },
        0x8538067: { name: 'Segment', type: 'Container' },
        0x14d9b74: { name: 'SeekHead', type: 'Container' },
        0xdbb: { name: 'Seek', type: 'Container' },
        0x13ab: { name: 'SeekID', type: 'Binary' },
        0x13ac: { name: 'SeekPosition', type: 'Uint' },
        0x549a966: { name: 'Info', type: 'Container' },
        0x33a4: { name: 'SegmentUID', type: 'Binary' },
        0x3384: { name: 'SegmentFilename', type: 'String' },
        0x1cb923: { name: 'PrevUID', type: 'Binary' },
        0x1c83ab: { name: 'PrevFilename', type: 'String' },
        0x1eb923: { name: 'NextUID', type: 'Binary' },
        0x1e83bb: { name: 'NextFilename', type: 'String' },
        0x444: { name: 'SegmentFamily', type: 'Binary' },
        0x2924: { name: 'ChapterTranslate', type: 'Container' },
        0x29fc: { name: 'ChapterTranslateEditionUID', type: 'Uint' },
        0x29bf: { name: 'ChapterTranslateCodec', type: 'Uint' },
        0x29a5: { name: 'ChapterTranslateID', type: 'Binary' },
        0xad7b1: { name: 'TimecodeScale', type: 'Uint' },
        0x489: { name: 'Duration', type: 'Float' },
        0x461: { name: 'DateUTC', type: 'Date' },
        0x3ba9: { name: 'Title', type: 'String' },
        0xd80: { name: 'MuxingApp', type: 'String' },
        0x1741: { name: 'WritingApp', type: 'String' },
        // 0xf43b675: { name: 'Cluster', type: 'Container' },
        0x67: { name: 'Timecode', type: 'Uint' },
        0x1854: { name: 'SilentTracks', type: 'Container' },
        0x18d7: { name: 'SilentTrackNumber', type: 'Uint' },
        0x27: { name: 'Position', type: 'Uint' },
        0x2b: { name: 'PrevSize', type: 'Uint' },
        0x23: { name: 'SimpleBlock', type: 'Binary' },
        0x20: { name: 'BlockGroup', type: 'Container' },
        0x21: { name: 'Block', type: 'Binary' },
        0x22: { name: 'BlockVirtual', type: 'Binary' },
        0x35a1: { name: 'BlockAdditions', type: 'Container' },
        0x26: { name: 'BlockMore', type: 'Container' },
        0x6e: { name: 'BlockAddID', type: 'Uint' },
        0x25: { name: 'BlockAdditional', type: 'Binary' },
        0x1b: { name: 'BlockDuration', type: 'Uint' },
        0x7a: { name: 'ReferencePriority', type: 'Uint' },
        0x7b: { name: 'ReferenceBlock', type: 'Int' },
        0x7d: { name: 'ReferenceVirtual', type: 'Int' },
        0x24: { name: 'CodecState', type: 'Binary' },
        0x35a2: { name: 'DiscardPadding', type: 'Int' },
        0xe: { name: 'Slices', type: 'Container' },
        0x68: { name: 'TimeSlice', type: 'Container' },
        0x4c: { name: 'LaceNumber', type: 'Uint' },
        0x4d: { name: 'FrameNumber', type: 'Uint' },
        0x4b: { name: 'BlockAdditionID', type: 'Uint' },
        0x4e: { name: 'Delay', type: 'Uint' },
        0x4f: { name: 'SliceDuration', type: 'Uint' },
        0x48: { name: 'ReferenceFrame', type: 'Container' },
        0x49: { name: 'ReferenceOffset', type: 'Uint' },
        0x4a: { name: 'ReferenceTimeCode', type: 'Uint' },
        0x2f: { name: 'EncryptedBlock', type: 'Binary' },
        0x654ae6b: { name: 'Tracks', type: 'Container' },
        0x2e: { name: 'TrackEntry', type: 'Container' },
        0x57: { name: 'TrackNumber', type: 'Uint' },
        0x33c5: { name: 'TrackUID', type: 'Uint' },
        0x3: { name: 'TrackType', type: 'Uint' },
        0x39: { name: 'FlagEnabled', type: 'Uint' },
        0x8: { name: 'FlagDefault', type: 'Uint' },
        0x15aa: { name: 'FlagForced', type: 'Uint' },
        0x1c: { name: 'FlagLacing', type: 'Uint' },
        0x2de7: { name: 'MinCache', type: 'Uint' },
        0x2df8: { name: 'MaxCache', type: 'Uint' },
        0x3e383: { name: 'DefaultDuration', type: 'Uint' },
        0x34e7a: { name: 'DefaultDecodedFieldDuration', type: 'Uint' },
        0x3314f: { name: 'TrackTimecodeScale', type: 'Float' },
        0x137f: { name: 'TrackOffset', type: 'Int' },
        0x15ee: { name: 'MaxBlockAdditionID', type: 'Uint' },
        0x136e: { name: 'Name', type: 'String' },
        0x2b59c: { name: 'Language', type: 'String' },
        0x6: { name: 'CodecID', type: 'String' },
        0x23a2: { name: 'CodecPrivate', type: 'Binary' },
        0x58688: { name: 'CodecName', type: 'String' },
        0x3446: { name: 'AttachmentLink', type: 'Uint' },
        0x1a9697: { name: 'CodecSettings', type: 'String' },
        0x1b4040: { name: 'CodecInfoURL', type: 'String' },
        0x6b240: { name: 'CodecDownloadURL', type: 'String' },
        0x2a: { name: 'CodecDecodeAll', type: 'Uint' },
        0x2fab: { name: 'TrackOverlay', type: 'Uint' },
        0x16aa: { name: 'CodecDelay', type: 'Uint' },
        0x16bb: { name: 'SeekPreRoll', type: 'Uint' },
        0x2624: { name: 'TrackTranslate', type: 'Container' },
        0x26fc: { name: 'TrackTranslateEditionUID', type: 'Uint' },
        0x26bf: { name: 'TrackTranslateCodec', type: 'Uint' },
        0x26a5: { name: 'TrackTranslateTrackID', type: 'Binary' },
        0x60: { name: 'Video', type: 'Container' },
        0x1a: { name: 'FlagInterlaced', type: 'Uint' },
        0x13b8: { name: 'StereoMode', type: 'Uint' },
        0x13c0: { name: 'AlphaMode', type: 'Uint' },
        0x13b9: { name: 'OldStereoMode', type: 'Uint' },
        0x30: { name: 'PixelWidth', type: 'Uint' },
        0x3a: { name: 'PixelHeight', type: 'Uint' },
        0x14aa: { name: 'PixelCropBottom', type: 'Uint' },
        0x14bb: { name: 'PixelCropTop', type: 'Uint' },
        0x14cc: { name: 'PixelCropLeft', type: 'Uint' },
        0x14dd: { name: 'PixelCropRight', type: 'Uint' },
        0x14b0: { name: 'DisplayWidth', type: 'Uint' },
        0x14ba: { name: 'DisplayHeight', type: 'Uint' },
        0x14b2: { name: 'DisplayUnit', type: 'Uint' },
        0x14b3: { name: 'AspectRatioType', type: 'Uint' },
        0xeb524: { name: 'ColourSpace', type: 'Binary' },
        0xfb523: { name: 'GammaValue', type: 'Float' },
        0x383e3: { name: 'FrameRate', type: 'Float' },
        0x61: { name: 'Audio', type: 'Container' },
        0x35: { name: 'SamplingFrequency', type: 'Float' },
        0x38b5: { name: 'OutputSamplingFrequency', type: 'Float' },
        0x1f: { name: 'Channels', type: 'Uint' },
        0x3d7b: { name: 'ChannelPositions', type: 'Binary' },
        0x2264: { name: 'BitDepth', type: 'Uint' },
        0x62: { name: 'TrackOperation', type: 'Container' },
        0x63: { name: 'TrackCombinePlanes', type: 'Container' },
        0x64: { name: 'TrackPlane', type: 'Container' },
        0x65: { name: 'TrackPlaneUID', type: 'Uint' },
        0x66: { name: 'TrackPlaneType', type: 'Uint' },
        0x69: { name: 'TrackJoinBlocks', type: 'Container' },
        0x6d: { name: 'TrackJoinUID', type: 'Uint' },
        0x40: { name: 'TrickTrackUID', type: 'Uint' },
        0x41: { name: 'TrickTrackSegmentUID', type: 'Binary' },
        0x46: { name: 'TrickTrackFlag', type: 'Uint' },
        0x47: { name: 'TrickMasterTrackUID', type: 'Uint' },
        0x44: { name: 'TrickMasterTrackSegmentUID', type: 'Binary' },
        0x2d80: { name: 'ContentEncodings', type: 'Container' },
        0x2240: { name: 'ContentEncoding', type: 'Container' },
        0x1031: { name: 'ContentEncodingOrder', type: 'Uint' },
        0x1032: { name: 'ContentEncodingScope', type: 'Uint' },
        0x1033: { name: 'ContentEncodingType', type: 'Uint' },
        0x1034: { name: 'ContentCompression', type: 'Container' },
        0x254: { name: 'ContentCompAlgo', type: 'Uint' },
        0x255: { name: 'ContentCompSettings', type: 'Binary' },
        0x1035: { name: 'ContentEncryption', type: 'Container' },
        0x7e1: { name: 'ContentEncAlgo', type: 'Uint' },
        0x7e2: { name: 'ContentEncKeyID', type: 'Binary' },
        0x7e3: { name: 'ContentSignature', type: 'Binary' },
        0x7e4: { name: 'ContentSigKeyID', type: 'Binary' },
        0x7e5: { name: 'ContentSigAlgo', type: 'Uint' },
        0x7e6: { name: 'ContentSigHashAlgo', type: 'Uint' },
        0xc53bb6b: { name: 'Cues', type: 'Container' },
        0x3b: { name: 'CuePoint', type: 'Container' },
        0x33: { name: 'CueTime', type: 'Uint' },
        0x37: { name: 'CueTrackPositions', type: 'Container' },
        0x77: { name: 'CueTrack', type: 'Uint' },
        0x71: { name: 'CueClusterPosition', type: 'Uint' },
        0x70: { name: 'CueRelativePosition', type: 'Uint' },
        0x32: { name: 'CueDuration', type: 'Uint' },
        0x1378: { name: 'CueBlockNumber', type: 'Uint' },
        0x6a: { name: 'CueCodecState', type: 'Uint' },
        0x5b: { name: 'CueReference', type: 'Container' },
        0x16: { name: 'CueRefTime', type: 'Uint' },
        0x17: { name: 'CueRefCluster', type: 'Uint' },
        0x135f: { name: 'CueRefNumber', type: 'Uint' },
        0x6b: { name: 'CueRefCodecState', type: 'Uint' },
        0x941a469: { name: 'Attachments', type: 'Container' },
        0x21a7: { name: 'AttachedFile', type: 'Container' },
        0x67e: { name: 'FileDescription', type: 'String' },
        0x66e: { name: 'FileName', type: 'String' },
        0x660: { name: 'FileMimeType', type: 'String' },
        0x65c: { name: 'FileData', type: 'Binary' },
        0x6ae: { name: 'FileUID', type: 'Uint' },
        0x675: { name: 'FileReferral', type: 'Binary' },
        0x661: { name: 'FileUsedStartTime', type: 'Uint' },
        0x662: { name: 'FileUsedEndTime', type: 'Uint' },
        0x43a770: { name: 'Chapters', type: 'Container' },
        0x5b9: { name: 'EditionEntry', type: 'Container' },
        0x5bc: { name: 'EditionUID', type: 'Uint' },
        0x5bd: { name: 'EditionFlagHidden', type: 'Uint' },
        0x5db: { name: 'EditionFlagDefault', type: 'Uint' },
        0x5dd: { name: 'EditionFlagOrdered', type: 'Uint' },
        0x36: { name: 'ChapterAtom', type: 'Container' },
        0x33c4: { name: 'ChapterUID', type: 'Uint' },
        0x1654: { name: 'ChapterStringUID', type: 'String' },
        0x11: { name: 'ChapterTimeStart', type: 'Uint' },
        0x12: { name: 'ChapterTimeEnd', type: 'Uint' },
        0x18: { name: 'ChapterFlagHidden', type: 'Uint' },
        0x598: { name: 'ChapterFlagEnabled', type: 'Uint' },
        0x2e67: { name: 'ChapterSegmentUID', type: 'Binary' },
        0x2ebc: { name: 'ChapterSegmentEditionUID', type: 'Uint' },
        0x23c3: { name: 'ChapterPhysicalEquiv', type: 'Uint' },
        0xf: { name: 'ChapterTrack', type: 'Container' },
        0x9: { name: 'ChapterTrackNumber', type: 'Uint' },
        0x0: { name: 'ChapterDisplay', type: 'Container' },
        0x5: { name: 'ChapString', type: 'String' },
        0x37c: { name: 'ChapLanguage', type: 'String' },
        0x37e: { name: 'ChapCountry', type: 'String' },
        0x2944: { name: 'ChapProcess', type: 'Container' },
        0x2955: { name: 'ChapProcessCodecID', type: 'Uint' },
        0x50d: { name: 'ChapProcessPrivate', type: 'Binary' },
        0x2911: { name: 'ChapProcessCommand', type: 'Container' },
        0x2922: { name: 'ChapProcessTime', type: 'Uint' },
        0x2933: { name: 'ChapProcessData', type: 'Binary' },
        0x254c367: { name: 'Tags', type: 'Container' },
        0x3373: { name: 'Tag', type: 'Container' },
        0x23c0: { name: 'Targets', type: 'Container' },
        0x28ca: { name: 'TargetTypeValue', type: 'Uint' },
        0x23ca: { name: 'TargetType', type: 'String' },
        0x23c5: { name: 'TagTrackUID', type: 'Uint' },
        0x23c9: { name: 'TagEditionUID', type: 'Uint' },
        0x23c4: { name: 'TagChapterUID', type: 'Uint' },
        0x23c6: { name: 'TagAttachmentUID', type: 'Uint' },
        0x27c8: { name: 'SimpleTag', type: 'Container' },
        0x5a3: { name: 'TagName', type: 'String' },
        0x47a: { name: 'TagLanguage', type: 'String' },
        0x484: { name: 'TagDefault', type: 'Uint' },
        0x487: { name: 'TagString', type: 'String' },
        0x485: { name: 'TagBinary', type: 'Binary' }
    };

    function doInherit(newClass, baseClass) {
        newClass.prototype = Object.create(baseClass.prototype);
        newClass.prototype.constructor = newClass;
    }

    function WebmBase(name, type) {
        this.name = name || 'Unknown';
        this.type = type || 'Unknown';
    }
    WebmBase.prototype.updateBySource = function() { };
    WebmBase.prototype.setSource = function(source) {
        this.source = source;
        this.updateBySource();
    };
    WebmBase.prototype.updateByData = function() { };
    WebmBase.prototype.setData = function(data) {
        this.data = data;
        this.updateByData();
    };

    function WebmUint(name, type) {
        WebmBase.call(this, name, type || 'Uint');
    }
    doInherit(WebmUint, WebmBase);
    function padHex(hex) {
        return hex.length % 2 === 1 ? '0' + hex : hex;
    }
    WebmUint.prototype.updateBySource = function() {
        // use hex representation of a number instead of number value
        this.data = '';
        for (var i = 0; i < this.source.length; i++) {
            var hex = this.source[i].toString(16);
            this.data += padHex(hex);
        }
    };
    WebmUint.prototype.updateByData = function() {
        var length = this.data.length / 2;
        this.source = new Uint8Array(length);
        for (var i = 0; i < length; i++) {
            var hex = this.data.substr(i * 2, 2);
            this.source[i] = parseInt(hex, 16);
        }
    };
    WebmUint.prototype.getValue = function() {
        return parseInt(this.data, 16);
    };
    WebmUint.prototype.setValue = function(value) {
        this.setData(padHex(value.toString(16)));
    };

    function WebmFloat(name, type) {
        WebmBase.call(this, name, type || 'Float');
    }
    doInherit(WebmFloat, WebmBase);
    WebmFloat.prototype.getFloatArrayType = function() {
        return this.source && this.source.length === 4 ? Float32Array : Float64Array;
    };
    WebmFloat.prototype.updateBySource = function() {
        var byteArray = this.source.reverse();
        var floatArrayType = this.getFloatArrayType();
        var floatArray = new floatArrayType(byteArray.buffer);
        this.data = floatArray[0];
    };
    WebmFloat.prototype.updateByData = function() {
        var floatArrayType = this.getFloatArrayType();
        var floatArray = new floatArrayType([ this.data ]);
        var byteArray = new Uint8Array(floatArray.buffer);
        this.source = byteArray.reverse();
    };
    WebmFloat.prototype.getValue = function() {
        return this.data;
    };
    WebmFloat.prototype.setValue = function(value) {
        this.setData(value);
    };

    function WebmContainer(name, type) {
        WebmBase.call(this, name, type || 'Container');
    }
    doInherit(WebmContainer, WebmBase);
    WebmContainer.prototype.readByte = function() {
        return this.source[this.offset++];
    };
    WebmContainer.prototype.readUint = function() {
        var firstByte = this.readByte();
        var bytes = 8 - firstByte.toString(2).length;
        var value = firstByte - (1 << (7 - bytes));
        for (var i = 0; i < bytes; i++) {
            // don't use bit operators to support x86
            value *= 256;
            value += this.readByte();
        }
        return value;
    };
    WebmContainer.prototype.updateBySource = function() {
        this.data = [];
        for (this.offset = 0; this.offset < this.source.length; this.offset = end) {
            var id = this.readUint();
            var len = this.readUint();
            var end = Math.min(this.offset + len, this.source.length);
            var data = this.source.slice(this.offset, end);

            var info = sections[id] || { name: 'Unknown', type: 'Unknown' };
            var ctr = WebmBase;
            switch (info.type) {
                case 'Container':
                    ctr = WebmContainer;
                    break;
                case 'Uint':
                    ctr = WebmUint;
                    break;
                case 'Float':
                    ctr = WebmFloat;
                    break;
            }
            var section = new ctr(info.name, info.type);
            section.setSource(data);
            this.data.push({
                id: id,
                idHex: id.toString(16),
                data: section
            });
        }
    };
    WebmContainer.prototype.writeUint = function(x, draft) {
        for (var bytes = 1, flag = 0x80; x >= flag && bytes < 8; bytes++, flag *= 0x80) { }

        if (!draft) {
            var value = flag + x;
            for (var i = bytes - 1; i >= 0; i--) {
                // don't use bit operators to support x86
                var c = value % 256;
                this.source[this.offset + i] = c;
                value = (value - c) / 256;
            }
        }

        this.offset += bytes;
    };
    WebmContainer.prototype.writeSections = function(draft) {
        this.offset = 0;
        for (var i = 0; i < this.data.length; i++) {
            var section = this.data[i],
                content = section.data.source,
                contentLength = content.length;
            this.writeUint(section.id, draft);
            this.writeUint(contentLength, draft);
            if (!draft) {
                this.source.set(content, this.offset);
            }
            this.offset += contentLength;
        }
        return this.offset;
    };
    WebmContainer.prototype.updateByData = function() {
        // run without accessing this.source to determine total length - need to know it to create Uint8Array
        var length = this.writeSections('draft');
        this.source = new Uint8Array(length);
        // now really write data
        this.writeSections();
    };
    WebmContainer.prototype.getSectionById = function(id) {
        for (var i = 0; i < this.data.length; i++) {
            var section = this.data[i];
            if (section.id === id) {
                return section.data;
            }
        }
        return null;
    };

    function WebmFile(source) {
        WebmContainer.call(this, 'File', 'File');
        this.setSource(source);
    }
    doInherit(WebmFile, WebmContainer);
    WebmFile.prototype.fixDuration = function(duration, options) {
        var logger = options && options.logger;
        if (logger === undefined) {
            logger = function(message) {
                console.log(message);
            };
        } else if (!logger) {
            logger = function() { };
        }

        var segmentSection = this.getSectionById(0x8538067);
        if (!segmentSection) {
            logger('[fix-webm-duration] Segment section is missing');
            return false;
        }

        var infoSection = segmentSection.getSectionById(0x549a966);
        if (!infoSection) {
            logger('[fix-webm-duration] Info section is missing');
            return false;
        }

        var timeScaleSection = infoSection.getSectionById(0xad7b1);
        if (!timeScaleSection) {
            logger('[fix-webm-duration] TimecodeScale section is missing');
            return false;
        }

        var durationSection = infoSection.getSectionById(0x489);
        if (durationSection) {
            if (durationSection.getValue() <= 0) {
                logger(`[fix-webm-duration] Duration section is present, but the value is ${durationSection.getValue()}`);
                durationSection.setValue(duration);
            } else {
                logger(`[fix-webm-duration] Duration section is present, and the value is ${durationSection.getValue()}`);
                return false;
            }
        } else {
            logger('[fix-webm-duration] Duration section is missing');
            // append Duration section
            durationSection = new WebmFloat('Duration', 'Float');
            durationSection.setValue(duration);
            infoSection.data.push({
                id: 0x489,
                data: durationSection
            });
        }

        // set default time scale to 1 millisecond (1000000 nanoseconds)
        timeScaleSection.setValue(1000000);
        infoSection.updateByData();
        segmentSection.updateByData();
        this.updateByData();

        return true;
    };
    WebmFile.prototype.toBlob = function(mimeType) {
        return new Blob([ this.source.buffer ], { type: mimeType || 'video/webm' });
    };

    function fixWebmDuration(blob, duration, callback, options) {
        // The callback may be omitted - then the third argument is options
        if (typeof callback === "object") {
            options = callback;
            callback = undefined;
        }

        if (!callback) {
            return new Promise(function(resolve) {
                fixWebmDuration(blob, duration, resolve, options);
            });
        }

        try {
            var reader = new FileReader();
            reader.onloadend = function() {
                try {
                    var file = new WebmFile(new Uint8Array(reader.result));
                    if (file.fixDuration(duration, options)) {
                        blob = file.toBlob(blob.type);
                    }
                } catch (ex) {
                    // ignore
                }
                callback(blob);
            };
            reader.readAsArrayBuffer(blob);
        } catch (ex) {
            callback(blob);
        }
    }

    // Support AMD import default
    fixWebmDuration.default = fixWebmDuration;

    return fixWebmDuration;
});

/* ==== mp4-muxer v5.2.2（MIT）：把 WebCodecs 编出的 H.264 封成 mp4（WA 只认 mp4/3gpp 视频）==== */
"use strict";
var Mp4Muxer = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
  var __accessCheck = (obj, member, msg) => {
    if (!member.has(obj))
      throw TypeError("Cannot " + msg);
  };
  var __privateGet = (obj, member, getter) => {
    __accessCheck(obj, member, "read from private field");
    return getter ? getter.call(obj) : member.get(obj);
  };
  var __privateAdd = (obj, member, value) => {
    if (member.has(obj))
      throw TypeError("Cannot add the same private member more than once");
    member instanceof WeakSet ? member.add(obj) : member.set(obj, value);
  };
  var __privateSet = (obj, member, value, setter) => {
    __accessCheck(obj, member, "write to private field");
    setter ? setter.call(obj, value) : member.set(obj, value);
    return value;
  };
  var __privateWrapper = (obj, member, setter, getter) => ({
    set _(value) {
      __privateSet(obj, member, value, setter);
    },
    get _() {
      return __privateGet(obj, member, getter);
    }
  });
  var __privateMethod = (obj, member, method) => {
    __accessCheck(obj, member, "access private method");
    return method;
  };

  // src/index.ts
  var src_exports = {};
  __export(src_exports, {
    ArrayBufferTarget: () => ArrayBufferTarget,
    FileSystemWritableFileStreamTarget: () => FileSystemWritableFileStreamTarget,
    Muxer: () => Muxer,
    StreamTarget: () => StreamTarget
  });

  // src/misc.ts
  var bytes = new Uint8Array(8);
  var view = new DataView(bytes.buffer);
  var u8 = (value) => {
    return [(value % 256 + 256) % 256];
  };
  var u16 = (value) => {
    view.setUint16(0, value, false);
    return [bytes[0], bytes[1]];
  };
  var i16 = (value) => {
    view.setInt16(0, value, false);
    return [bytes[0], bytes[1]];
  };
  var u24 = (value) => {
    view.setUint32(0, value, false);
    return [bytes[1], bytes[2], bytes[3]];
  };
  var u32 = (value) => {
    view.setUint32(0, value, false);
    return [bytes[0], bytes[1], bytes[2], bytes[3]];
  };
  var i32 = (value) => {
    view.setInt32(0, value, false);
    return [bytes[0], bytes[1], bytes[2], bytes[3]];
  };
  var u64 = (value) => {
    view.setUint32(0, Math.floor(value / 2 ** 32), false);
    view.setUint32(4, value, false);
    return [bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7]];
  };
  var fixed_8_8 = (value) => {
    view.setInt16(0, 2 ** 8 * value, false);
    return [bytes[0], bytes[1]];
  };
  var fixed_16_16 = (value) => {
    view.setInt32(0, 2 ** 16 * value, false);
    return [bytes[0], bytes[1], bytes[2], bytes[3]];
  };
  var fixed_2_30 = (value) => {
    view.setInt32(0, 2 ** 30 * value, false);
    return [bytes[0], bytes[1], bytes[2], bytes[3]];
  };
  var ascii = (text, nullTerminated = false) => {
    let bytes2 = Array(text.length).fill(null).map((_, i) => text.charCodeAt(i));
    if (nullTerminated)
      bytes2.push(0);
    return bytes2;
  };
  var last = (arr) => {
    return arr && arr[arr.length - 1];
  };
  var lastPresentedSample = (samples) => {
    let result = void 0;
    for (let sample of samples) {
      if (!result || sample.presentationTimestamp > result.presentationTimestamp) {
        result = sample;
      }
    }
    return result;
  };
  var intoTimescale = (timeInSeconds, timescale, round = true) => {
    let value = timeInSeconds * timescale;
    return round ? Math.round(value) : value;
  };
  var rotationMatrix = (rotationInDegrees) => {
    let theta = rotationInDegrees * (Math.PI / 180);
    let cosTheta = Math.cos(theta);
    let sinTheta = Math.sin(theta);
    return [
      cosTheta,
      sinTheta,
      0,
      -sinTheta,
      cosTheta,
      0,
      0,
      0,
      1
    ];
  };
  var IDENTITY_MATRIX = rotationMatrix(0);
  var matrixToBytes = (matrix) => {
    return [
      fixed_16_16(matrix[0]),
      fixed_16_16(matrix[1]),
      fixed_2_30(matrix[2]),
      fixed_16_16(matrix[3]),
      fixed_16_16(matrix[4]),
      fixed_2_30(matrix[5]),
      fixed_16_16(matrix[6]),
      fixed_16_16(matrix[7]),
      fixed_2_30(matrix[8])
    ];
  };
  var deepClone = (x) => {
    if (!x)
      return x;
    if (typeof x !== "object")
      return x;
    if (Array.isArray(x))
      return x.map(deepClone);
    return Object.fromEntries(Object.entries(x).map(([key, value]) => [key, deepClone(value)]));
  };
  var isU32 = (value) => {
    return value >= 0 && value < 2 ** 32;
  };

  // src/box.ts
  var box = (type, contents, children) => ({
    type,
    contents: contents && new Uint8Array(contents.flat(10)),
    children
  });
  var fullBox = (type, version, flags, contents, children) => box(
    type,
    [u8(version), u24(flags), contents ?? []],
    children
  );
  var ftyp = (details) => {
    let minorVersion = 512;
    if (details.fragmented)
      return box("ftyp", [
        ascii("iso5"),
        // Major brand
        u32(minorVersion),
        // Minor version
        // Compatible brands
        ascii("iso5"),
        ascii("iso6"),
        ascii("mp41")
      ]);
    return box("ftyp", [
      ascii("isom"),
      // Major brand
      u32(minorVersion),
      // Minor version
      // Compatible brands
      ascii("isom"),
      details.holdsAvc ? ascii("avc1") : [],
      ascii("mp41")
    ]);
  };
  var mdat = (reserveLargeSize) => ({ type: "mdat", largeSize: reserveLargeSize });
  var free = (size) => ({ type: "free", size });
  var moov = (tracks, creationTime, fragmented = false) => box("moov", null, [
    mvhd(creationTime, tracks),
    ...tracks.map((x) => trak(x, creationTime)),
    fragmented ? mvex(tracks) : null
  ]);
  var mvhd = (creationTime, tracks) => {
    let duration = intoTimescale(Math.max(
      0,
      ...tracks.filter((x) => x.samples.length > 0).map((x) => {
        const lastSample = lastPresentedSample(x.samples);
        return lastSample.presentationTimestamp + lastSample.duration;
      })
    ), GLOBAL_TIMESCALE);
    let nextTrackId = Math.max(...tracks.map((x) => x.id)) + 1;
    let needsU64 = !isU32(creationTime) || !isU32(duration);
    let u32OrU64 = needsU64 ? u64 : u32;
    return fullBox("mvhd", +needsU64, 0, [
      u32OrU64(creationTime),
      // Creation time
      u32OrU64(creationTime),
      // Modification time
      u32(GLOBAL_TIMESCALE),
      // Timescale
      u32OrU64(duration),
      // Duration
      fixed_16_16(1),
      // Preferred rate
      fixed_8_8(1),
      // Preferred volume
      Array(10).fill(0),
      // Reserved
      matrixToBytes(IDENTITY_MATRIX),
      // Matrix
      Array(24).fill(0),
      // Pre-defined
      u32(nextTrackId)
      // Next track ID
    ]);
  };
  var trak = (track, creationTime) => box("trak", null, [
    tkhd(track, creationTime),
    mdia(track, creationTime)
  ]);
  var tkhd = (track, creationTime) => {
    let lastSample = lastPresentedSample(track.samples);
    let durationInGlobalTimescale = intoTimescale(
      lastSample ? lastSample.presentationTimestamp + lastSample.duration : 0,
      GLOBAL_TIMESCALE
    );
    let needsU64 = !isU32(creationTime) || !isU32(durationInGlobalTimescale);
    let u32OrU64 = needsU64 ? u64 : u32;
    let matrix;
    if (track.info.type === "video") {
      matrix = typeof track.info.rotation === "number" ? rotationMatrix(track.info.rotation) : track.info.rotation;
    } else {
      matrix = IDENTITY_MATRIX;
    }
    return fullBox("tkhd", +needsU64, 3, [
      u32OrU64(creationTime),
      // Creation time
      u32OrU64(creationTime),
      // Modification time
      u32(track.id),
      // Track ID
      u32(0),
      // Reserved
      u32OrU64(durationInGlobalTimescale),
      // Duration
      Array(8).fill(0),
      // Reserved
      u16(0),
      // Layer
      u16(0),
      // Alternate group
      fixed_8_8(track.info.type === "audio" ? 1 : 0),
      // Volume
      u16(0),
      // Reserved
      matrixToBytes(matrix),
      // Matrix
      fixed_16_16(track.info.type === "video" ? track.info.width : 0),
      // Track width
      fixed_16_16(track.info.type === "video" ? track.info.height : 0)
      // Track height
    ]);
  };
  var mdia = (track, creationTime) => box("mdia", null, [
    mdhd(track, creationTime),
    hdlr(track.info.type === "video" ? "vide" : "soun"),
    minf(track)
  ]);
  var mdhd = (track, creationTime) => {
    let lastSample = lastPresentedSample(track.samples);
    let localDuration = intoTimescale(
      lastSample ? lastSample.presentationTimestamp + lastSample.duration : 0,
      track.timescale
    );
    let needsU64 = !isU32(creationTime) || !isU32(localDuration);
    let u32OrU64 = needsU64 ? u64 : u32;
    return fullBox("mdhd", +needsU64, 0, [
      u32OrU64(creationTime),
      // Creation time
      u32OrU64(creationTime),
      // Modification time
      u32(track.timescale),
      // Timescale
      u32OrU64(localDuration),
      // Duration
      u16(21956),
      // Language ("und", undetermined)
      u16(0)
      // Quality
    ]);
  };
  var hdlr = (componentSubtype) => fullBox("hdlr", 0, 0, [
    ascii("mhlr"),
    // Component type
    ascii(componentSubtype),
    // Component subtype
    u32(0),
    // Component manufacturer
    u32(0),
    // Component flags
    u32(0),
    // Component flags mask
    ascii("mp4-muxer-hdlr", true)
    // Component name
  ]);
  var minf = (track) => box("minf", null, [
    track.info.type === "video" ? vmhd() : smhd(),
    dinf(),
    stbl(track)
  ]);
  var vmhd = () => fullBox("vmhd", 0, 1, [
    u16(0),
    // Graphics mode
    u16(0),
    // Opcolor R
    u16(0),
    // Opcolor G
    u16(0)
    // Opcolor B
  ]);
  var smhd = () => fullBox("smhd", 0, 0, [
    u16(0),
    // Balance
    u16(0)
    // Reserved
  ]);
  var dinf = () => box("dinf", null, [
    dref()
  ]);
  var dref = () => fullBox("dref", 0, 0, [
    u32(1)
    // Entry count
  ], [
    url()
  ]);
  var url = () => fullBox("url ", 0, 1);
  var stbl = (track) => {
    const needsCtts = track.compositionTimeOffsetTable.length > 1 || track.compositionTimeOffsetTable.some((x) => x.sampleCompositionTimeOffset !== 0);
    return box("stbl", null, [
      stsd(track),
      stts(track),
      stss(track),
      stsc(track),
      stsz(track),
      stco(track),
      needsCtts ? ctts(track) : null
    ]);
  };
  var stsd = (track) => fullBox("stsd", 0, 0, [
    u32(1)
    // Entry count
  ], [
    track.info.type === "video" ? videoSampleDescription(
      VIDEO_CODEC_TO_BOX_NAME[track.info.codec],
      track
    ) : soundSampleDescription(
      AUDIO_CODEC_TO_BOX_NAME[track.info.codec],
      track
    )
  ]);
  var videoSampleDescription = (compressionType, track) => box(compressionType, [
    Array(6).fill(0),
    // Reserved
    u16(1),
    // Data reference index
    u16(0),
    // Pre-defined
    u16(0),
    // Reserved
    Array(12).fill(0),
    // Pre-defined
    u16(track.info.width),
    // Width
    u16(track.info.height),
    // Height
    u32(4718592),
    // Horizontal resolution
    u32(4718592),
    // Vertical resolution
    u32(0),
    // Reserved
    u16(1),
    // Frame count
    Array(32).fill(0),
    // Compressor name
    u16(24),
    // Depth
    i16(65535)
    // Pre-defined
  ], [
    VIDEO_CODEC_TO_CONFIGURATION_BOX[track.info.codec](track),
    track.info.decoderConfig.colorSpace ? colr(track) : null
  ]);
  var COLOR_PRIMARIES_MAP = {
    "bt709": 1,
    // ITU-R BT.709
    "bt470bg": 5,
    // ITU-R BT.470BG
    "smpte170m": 6
    // ITU-R BT.601 525 - SMPTE 170M
  };
  var TRANSFER_CHARACTERISTICS_MAP = {
    "bt709": 1,
    // ITU-R BT.709
    "smpte170m": 6,
    // SMPTE 170M
    "iec61966-2-1": 13
    // IEC 61966-2-1
  };
  var MATRIX_COEFFICIENTS_MAP = {
    "rgb": 0,
    // Identity
    "bt709": 1,
    // ITU-R BT.709
    "bt470bg": 5,
    // ITU-R BT.470BG
    "smpte170m": 6
    // SMPTE 170M
  };
  var colr = (track) => box("colr", [
    ascii("nclx"),
    // Colour type
    u16(COLOR_PRIMARIES_MAP[track.info.decoderConfig.colorSpace.primaries]),
    // Colour primaries
    u16(TRANSFER_CHARACTERISTICS_MAP[track.info.decoderConfig.colorSpace.transfer]),
    // Transfer characteristics
    u16(MATRIX_COEFFICIENTS_MAP[track.info.decoderConfig.colorSpace.matrix]),
    // Matrix coefficients
    u8((track.info.decoderConfig.colorSpace.fullRange ? 1 : 0) << 7)
    // Full range flag
  ]);
  var avcC = (track) => track.info.decoderConfig && box("avcC", [
    // For AVC, description is an AVCDecoderConfigurationRecord, so nothing else to do here
    ...new Uint8Array(track.info.decoderConfig.description)
  ]);
  var hvcC = (track) => track.info.decoderConfig && box("hvcC", [
    // For HEVC, description is a HEVCDecoderConfigurationRecord, so nothing else to do here
    ...new Uint8Array(track.info.decoderConfig.description)
  ]);
  var vpcC = (track) => {
    if (!track.info.decoderConfig) {
      return null;
    }
    let decoderConfig = track.info.decoderConfig;
    if (!decoderConfig.colorSpace) {
      throw new Error(`'colorSpace' is required in the decoder config for VP9.`);
    }
    let parts = decoderConfig.codec.split(".");
    let profile = Number(parts[1]);
    let level = Number(parts[2]);
    let bitDepth = Number(parts[3]);
    let chromaSubsampling = 0;
    let thirdByte = (bitDepth << 4) + (chromaSubsampling << 1) + Number(decoderConfig.colorSpace.fullRange);
    let colourPrimaries = 2;
    let transferCharacteristics = 2;
    let matrixCoefficients = 2;
    return fullBox("vpcC", 1, 0, [
      u8(profile),
      // Profile
      u8(level),
      // Level
      u8(thirdByte),
      // Bit depth, chroma subsampling, full range
      u8(colourPrimaries),
      // Colour primaries
      u8(transferCharacteristics),
      // Transfer characteristics
      u8(matrixCoefficients),
      // Matrix coefficients
      u16(0)
      // Codec initialization data size
    ]);
  };
  var av1C = () => {
    let marker = 1;
    let version = 1;
    let firstByte = (marker << 7) + version;
    return box("av1C", [
      firstByte,
      0,
      0,
      0
    ]);
  };
  var soundSampleDescription = (compressionType, track) => box(compressionType, [
    Array(6).fill(0),
    // Reserved
    u16(1),
    // Data reference index
    u16(0),
    // Version
    u16(0),
    // Revision level
    u32(0),
    // Vendor
    u16(track.info.numberOfChannels),
    // Number of channels
    u16(16),
    // Sample size (bits)
    u16(0),
    // Compression ID
    u16(0),
    // Packet size
    fixed_16_16(track.info.sampleRate)
    // Sample rate
  ], [
    AUDIO_CODEC_TO_CONFIGURATION_BOX[track.info.codec](track)
  ]);
  var esds = (track) => {
    let description = new Uint8Array(track.info.decoderConfig.description);
    return fullBox("esds", 0, 0, [
      // https://stackoverflow.com/a/54803118
      u32(58753152),
      // TAG(3) = Object Descriptor ([2])
      u8(32 + description.byteLength),
      // length of this OD (which includes the next 2 tags)
      u16(1),
      // ES_ID = 1
      u8(0),
      // flags etc = 0
      u32(75530368),
      // TAG(4) = ES Descriptor ([2]) embedded in above OD
      u8(18 + description.byteLength),
      // length of this ESD
      u8(64),
      // MPEG-4 Audio
      u8(21),
      // stream type(6bits)=5 audio, flags(2bits)=1
      u24(0),
      // 24bit buffer size
      u32(130071),
      // max bitrate
      u32(130071),
      // avg bitrate
      u32(92307584),
      // TAG(5) = ASC ([2],[3]) embedded in above OD
      u8(description.byteLength),
      // length
      ...description,
      u32(109084800),
      // TAG(6)
      u8(1),
      // length
      u8(2)
      // data
    ]);
  };
  var dOps = (track) => {
    let preskip = 3840;
    let gain = 0;
    const description = track.info.decoderConfig?.description;
    if (description) {
      if (description.byteLength < 18) {
        throw new TypeError("Invalid decoder description provided for Opus; must be at least 18 bytes long.");
      }
      const view2 = ArrayBuffer.isView(description) ? new DataView(description.buffer, description.byteOffset, description.byteLength) : new DataView(description);
      preskip = view2.getUint16(10, true);
      gain = view2.getInt16(14, true);
    }
    return box("dOps", [
      u8(0),
      // Version
      u8(track.info.numberOfChannels),
      // OutputChannelCount
      u16(preskip),
      u32(track.info.sampleRate),
      // InputSampleRate
      fixed_8_8(gain),
      // OutputGain
      u8(0)
      // ChannelMappingFamily
    ]);
  };
  var stts = (track) => {
    return fullBox("stts", 0, 0, [
      u32(track.timeToSampleTable.length),
      // Number of entries
      track.timeToSampleTable.map((x) => [
        // Time-to-sample table
        u32(x.sampleCount),
        // Sample count
        u32(x.sampleDelta)
        // Sample duration
      ])
    ]);
  };
  var stss = (track) => {
    if (track.samples.every((x) => x.type === "key"))
      return null;
    let keySamples = [...track.samples.entries()].filter(([, sample]) => sample.type === "key");
    return fullBox("stss", 0, 0, [
      u32(keySamples.length),
      // Number of entries
      keySamples.map(([index]) => u32(index + 1))
      // Sync sample table
    ]);
  };
  var stsc = (track) => {
    return fullBox("stsc", 0, 0, [
      u32(track.compactlyCodedChunkTable.length),
      // Number of entries
      track.compactlyCodedChunkTable.map((x) => [
        // Sample-to-chunk table
        u32(x.firstChunk),
        // First chunk
        u32(x.samplesPerChunk),
        // Samples per chunk
        u32(1)
        // Sample description index
      ])
    ]);
  };
  var stsz = (track) => fullBox("stsz", 0, 0, [
    u32(0),
    // Sample size (0 means non-constant size)
    u32(track.samples.length),
    // Number of entries
    track.samples.map((x) => u32(x.size))
    // Sample size table
  ]);
  var stco = (track) => {
    if (track.finalizedChunks.length > 0 && last(track.finalizedChunks).offset >= 2 ** 32) {
      return fullBox("co64", 0, 0, [
        u32(track.finalizedChunks.length),
        // Number of entries
        track.finalizedChunks.map((x) => u64(x.offset))
        // Chunk offset table
      ]);
    }
    return fullBox("stco", 0, 0, [
      u32(track.finalizedChunks.length),
      // Number of entries
      track.finalizedChunks.map((x) => u32(x.offset))
      // Chunk offset table
    ]);
  };
  var ctts = (track) => {
    return fullBox("ctts", 0, 0, [
      u32(track.compositionTimeOffsetTable.length),
      // Number of entries
      track.compositionTimeOffsetTable.map((x) => [
        // Time-to-sample table
        u32(x.sampleCount),
        // Sample count
        u32(x.sampleCompositionTimeOffset)
        // Sample offset
      ])
    ]);
  };
  var mvex = (tracks) => {
    return box("mvex", null, tracks.map(trex));
  };
  var trex = (track) => {
    return fullBox("trex", 0, 0, [
      u32(track.id),
      // Track ID
      u32(1),
      // Default sample description index
      u32(0),
      // Default sample duration
      u32(0),
      // Default sample size
      u32(0)
      // Default sample flags
    ]);
  };
  var moof = (sequenceNumber, tracks) => {
    return box("moof", null, [
      mfhd(sequenceNumber),
      ...tracks.map(traf)
    ]);
  };
  var mfhd = (sequenceNumber) => {
    return fullBox("mfhd", 0, 0, [
      u32(sequenceNumber)
      // Sequence number
    ]);
  };
  var fragmentSampleFlags = (sample) => {
    let byte1 = 0;
    let byte2 = 0;
    let byte3 = 0;
    let byte4 = 0;
    let sampleIsDifferenceSample = sample.type === "delta";
    byte2 |= +sampleIsDifferenceSample;
    if (sampleIsDifferenceSample) {
      byte1 |= 1;
    } else {
      byte1 |= 2;
    }
    return byte1 << 24 | byte2 << 16 | byte3 << 8 | byte4;
  };
  var traf = (track) => {
    return box("traf", null, [
      tfhd(track),
      tfdt(track),
      trun(track)
    ]);
  };
  var tfhd = (track) => {
    let tfFlags = 0;
    tfFlags |= 8;
    tfFlags |= 16;
    tfFlags |= 32;
    tfFlags |= 131072;
    let referenceSample = track.currentChunk.samples[1] ?? track.currentChunk.samples[0];
    let referenceSampleInfo = {
      duration: referenceSample.timescaleUnitsToNextSample,
      size: referenceSample.size,
      flags: fragmentSampleFlags(referenceSample)
    };
    return fullBox("tfhd", 0, tfFlags, [
      u32(track.id),
      // Track ID
      u32(referenceSampleInfo.duration),
      // Default sample duration
      u32(referenceSampleInfo.size),
      // Default sample size
      u32(referenceSampleInfo.flags)
      // Default sample flags
    ]);
  };
  var tfdt = (track) => {
    return fullBox("tfdt", 1, 0, [
      u64(intoTimescale(track.currentChunk.startTimestamp, track.timescale))
      // Base Media Decode Time
    ]);
  };
  var trun = (track) => {
    let allSampleDurations = track.currentChunk.samples.map((x) => x.timescaleUnitsToNextSample);
    let allSampleSizes = track.currentChunk.samples.map((x) => x.size);
    let allSampleFlags = track.currentChunk.samples.map(fragmentSampleFlags);
    let allSampleCompositionTimeOffsets = track.currentChunk.samples.map((x) => intoTimescale(x.presentationTimestamp - x.decodeTimestamp, track.timescale));
    let uniqueSampleDurations = new Set(allSampleDurations);
    let uniqueSampleSizes = new Set(allSampleSizes);
    let uniqueSampleFlags = new Set(allSampleFlags);
    let uniqueSampleCompositionTimeOffsets = new Set(allSampleCompositionTimeOffsets);
    let firstSampleFlagsPresent = uniqueSampleFlags.size === 2 && allSampleFlags[0] !== allSampleFlags[1];
    let sampleDurationPresent = uniqueSampleDurations.size > 1;
    let sampleSizePresent = uniqueSampleSizes.size > 1;
    let sampleFlagsPresent = !firstSampleFlagsPresent && uniqueSampleFlags.size > 1;
    let sampleCompositionTimeOffsetsPresent = uniqueSampleCompositionTimeOffsets.size > 1 || [...uniqueSampleCompositionTimeOffsets].some((x) => x !== 0);
    let flags = 0;
    flags |= 1;
    flags |= 4 * +firstSampleFlagsPresent;
    flags |= 256 * +sampleDurationPresent;
    flags |= 512 * +sampleSizePresent;
    flags |= 1024 * +sampleFlagsPresent;
    flags |= 2048 * +sampleCompositionTimeOffsetsPresent;
    return fullBox("trun", 1, flags, [
      u32(track.currentChunk.samples.length),
      // Sample count
      u32(track.currentChunk.offset - track.currentChunk.moofOffset || 0),
      // Data offset
      firstSampleFlagsPresent ? u32(allSampleFlags[0]) : [],
      track.currentChunk.samples.map((_, i) => [
        sampleDurationPresent ? u32(allSampleDurations[i]) : [],
        // Sample duration
        sampleSizePresent ? u32(allSampleSizes[i]) : [],
        // Sample size
        sampleFlagsPresent ? u32(allSampleFlags[i]) : [],
        // Sample flags
        // Sample composition time offsets
        sampleCompositionTimeOffsetsPresent ? i32(allSampleCompositionTimeOffsets[i]) : []
      ])
    ]);
  };
  var mfra = (tracks) => {
    return box("mfra", null, [
      ...tracks.map(tfra),
      mfro()
    ]);
  };
  var tfra = (track, trackIndex) => {
    let version = 1;
    return fullBox("tfra", version, 0, [
      u32(track.id),
      // Track ID
      u32(63),
      // This specifies that traf number, trun number and sample number are 32-bit ints
      u32(track.finalizedChunks.length),
      // Number of entries
      track.finalizedChunks.map((chunk) => [
        u64(intoTimescale(chunk.startTimestamp, track.timescale)),
        // Time
        u64(chunk.moofOffset),
        // moof offset
        u32(trackIndex + 1),
        // traf number
        u32(1),
        // trun number
        u32(1)
        // Sample number
      ])
    ]);
  };
  var mfro = () => {
    return fullBox("mfro", 0, 0, [
      // This value needs to be overwritten manually from the outside, where the actual size of the enclosing mfra box
      // is known
      u32(0)
      // Size
    ]);
  };
  var VIDEO_CODEC_TO_BOX_NAME = {
    "avc": "avc1",
    "hevc": "hvc1",
    "vp9": "vp09",
    "av1": "av01"
  };
  var VIDEO_CODEC_TO_CONFIGURATION_BOX = {
    "avc": avcC,
    "hevc": hvcC,
    "vp9": vpcC,
    "av1": av1C
  };
  var AUDIO_CODEC_TO_BOX_NAME = {
    "aac": "mp4a",
    "opus": "Opus"
  };
  var AUDIO_CODEC_TO_CONFIGURATION_BOX = {
    "aac": esds,
    "opus": dOps
  };

  // src/target.ts
  var isTarget = Symbol("isTarget");
  var Target = class {
  };
  isTarget;
  var ArrayBufferTarget = class extends Target {
    constructor() {
      super(...arguments);
      this.buffer = null;
    }
  };
  var StreamTarget = class extends Target {
    constructor(options) {
      super();
      this.options = options;
      if (typeof options !== "object") {
        throw new TypeError("StreamTarget requires an options object to be passed to its constructor.");
      }
      if (options.onData) {
        if (typeof options.onData !== "function") {
          throw new TypeError("options.onData, when provided, must be a function.");
        }
        if (options.onData.length < 2) {
          throw new TypeError(
            "options.onData, when provided, must be a function that takes in at least two arguments (data and position). Ignoring the position argument, which specifies the byte offset at which the data is to be written, can lead to broken outputs."
          );
        }
      }
      if (options.chunked !== void 0 && typeof options.chunked !== "boolean") {
        throw new TypeError("options.chunked, when provided, must be a boolean.");
      }
      if (options.chunkSize !== void 0 && (!Number.isInteger(options.chunkSize) || options.chunkSize < 1024)) {
        throw new TypeError("options.chunkSize, when provided, must be an integer and not smaller than 1024.");
      }
    }
  };
  var FileSystemWritableFileStreamTarget = class extends Target {
    constructor(stream, options) {
      super();
      this.stream = stream;
      this.options = options;
      if (!(stream instanceof FileSystemWritableFileStream)) {
        throw new TypeError("FileSystemWritableFileStreamTarget requires a FileSystemWritableFileStream instance.");
      }
      if (options !== void 0 && typeof options !== "object") {
        throw new TypeError("FileSystemWritableFileStreamTarget's options, when provided, must be an object.");
      }
      if (options) {
        if (options.chunkSize !== void 0 && (!Number.isInteger(options.chunkSize) || options.chunkSize <= 0)) {
          throw new TypeError("options.chunkSize, when provided, must be a positive integer");
        }
      }
    }
  };

  // src/writer.ts
  var _helper, _helperView;
  var Writer = class {
    constructor() {
      this.pos = 0;
      __privateAdd(this, _helper, new Uint8Array(8));
      __privateAdd(this, _helperView, new DataView(__privateGet(this, _helper).buffer));
      /**
       * Stores the position from the start of the file to where boxes elements have been written. This is used to
       * rewrite/edit elements that were already added before, and to measure sizes of things.
       */
      this.offsets = /* @__PURE__ */ new WeakMap();
    }
    /** Sets the current position for future writes to a new one. */
    seek(newPos) {
      this.pos = newPos;
    }
    writeU32(value) {
      __privateGet(this, _helperView).setUint32(0, value, false);
      this.write(__privateGet(this, _helper).subarray(0, 4));
    }
    writeU64(value) {
      __privateGet(this, _helperView).setUint32(0, Math.floor(value / 2 ** 32), false);
      __privateGet(this, _helperView).setUint32(4, value, false);
      this.write(__privateGet(this, _helper).subarray(0, 8));
    }
    writeAscii(text) {
      for (let i = 0; i < text.length; i++) {
        __privateGet(this, _helperView).setUint8(i % 8, text.charCodeAt(i));
        if (i % 8 === 7)
          this.write(__privateGet(this, _helper));
      }
      if (text.length % 8 !== 0) {
        this.write(__privateGet(this, _helper).subarray(0, text.length % 8));
      }
    }
    writeBox(box2) {
      this.offsets.set(box2, this.pos);
      if (box2.contents && !box2.children) {
        this.writeBoxHeader(box2, box2.size ?? box2.contents.byteLength + 8);
        this.write(box2.contents);
      } else {
        let startPos = this.pos;
        this.writeBoxHeader(box2, 0);
        if (box2.contents)
          this.write(box2.contents);
        if (box2.children) {
          for (let child of box2.children)
            if (child)
              this.writeBox(child);
        }
        let endPos = this.pos;
        let size = box2.size ?? endPos - startPos;
        this.seek(startPos);
        this.writeBoxHeader(box2, size);
        this.seek(endPos);
      }
    }
    writeBoxHeader(box2, size) {
      this.writeU32(box2.largeSize ? 1 : size);
      this.writeAscii(box2.type);
      if (box2.largeSize)
        this.writeU64(size);
    }
    measureBoxHeader(box2) {
      return 8 + (box2.largeSize ? 8 : 0);
    }
    patchBox(box2) {
      let endPos = this.pos;
      this.seek(this.offsets.get(box2));
      this.writeBox(box2);
      this.seek(endPos);
    }
    measureBox(box2) {
      if (box2.contents && !box2.children) {
        let headerSize = this.measureBoxHeader(box2);
        return headerSize + box2.contents.byteLength;
      } else {
        let result = this.measureBoxHeader(box2);
        if (box2.contents)
          result += box2.contents.byteLength;
        if (box2.children) {
          for (let child of box2.children)
            if (child)
              result += this.measureBox(child);
        }
        return result;
      }
    }
  };
  _helper = new WeakMap();
  _helperView = new WeakMap();
  var _target, _buffer, _bytes, _maxPos, _ensureSize, ensureSize_fn;
  var ArrayBufferTargetWriter = class extends Writer {
    constructor(target) {
      super();
      __privateAdd(this, _ensureSize);
      __privateAdd(this, _target, void 0);
      __privateAdd(this, _buffer, new ArrayBuffer(2 ** 16));
      __privateAdd(this, _bytes, new Uint8Array(__privateGet(this, _buffer)));
      __privateAdd(this, _maxPos, 0);
      __privateSet(this, _target, target);
    }
    write(data) {
      __privateMethod(this, _ensureSize, ensureSize_fn).call(this, this.pos + data.byteLength);
      __privateGet(this, _bytes).set(data, this.pos);
      this.pos += data.byteLength;
      __privateSet(this, _maxPos, Math.max(__privateGet(this, _maxPos), this.pos));
    }
    finalize() {
      __privateMethod(this, _ensureSize, ensureSize_fn).call(this, this.pos);
      __privateGet(this, _target).buffer = __privateGet(this, _buffer).slice(0, Math.max(__privateGet(this, _maxPos), this.pos));
    }
  };
  _target = new WeakMap();
  _buffer = new WeakMap();
  _bytes = new WeakMap();
  _maxPos = new WeakMap();
  _ensureSize = new WeakSet();
  ensureSize_fn = function(size) {
    let newLength = __privateGet(this, _buffer).byteLength;
    while (newLength < size)
      newLength *= 2;
    if (newLength === __privateGet(this, _buffer).byteLength)
      return;
    let newBuffer = new ArrayBuffer(newLength);
    let newBytes = new Uint8Array(newBuffer);
    newBytes.set(__privateGet(this, _bytes), 0);
    __privateSet(this, _buffer, newBuffer);
    __privateSet(this, _bytes, newBytes);
  };
  var DEFAULT_CHUNK_SIZE = 2 ** 24;
  var MAX_CHUNKS_AT_ONCE = 2;
  var _target2, _sections, _chunked, _chunkSize, _chunks, _writeDataIntoChunks, writeDataIntoChunks_fn, _insertSectionIntoChunk, insertSectionIntoChunk_fn, _createChunk, createChunk_fn, _flushChunks, flushChunks_fn;
  var StreamTargetWriter = class extends Writer {
    constructor(target) {
      super();
      __privateAdd(this, _writeDataIntoChunks);
      __privateAdd(this, _insertSectionIntoChunk);
      __privateAdd(this, _createChunk);
      __privateAdd(this, _flushChunks);
      __privateAdd(this, _target2, void 0);
      __privateAdd(this, _sections, []);
      __privateAdd(this, _chunked, void 0);
      __privateAdd(this, _chunkSize, void 0);
      /**
       * The data is divided up into fixed-size chunks, whose contents are first filled in RAM and then flushed out.
       * A chunk is flushed if all of its contents have been written.
       */
      __privateAdd(this, _chunks, []);
      __privateSet(this, _target2, target);
      __privateSet(this, _chunked, target.options?.chunked ?? false);
      __privateSet(this, _chunkSize, target.options?.chunkSize ?? DEFAULT_CHUNK_SIZE);
    }
    write(data) {
      __privateGet(this, _sections).push({
        data: data.slice(),
        start: this.pos
      });
      this.pos += data.byteLength;
    }
    flush() {
      if (__privateGet(this, _sections).length === 0)
        return;
      let chunks = [];
      let sorted = [...__privateGet(this, _sections)].sort((a, b) => a.start - b.start);
      chunks.push({
        start: sorted[0].start,
        size: sorted[0].data.byteLength
      });
      for (let i = 1; i < sorted.length; i++) {
        let lastChunk = chunks[chunks.length - 1];
        let section = sorted[i];
        if (section.start <= lastChunk.start + lastChunk.size) {
          lastChunk.size = Math.max(lastChunk.size, section.start + section.data.byteLength - lastChunk.start);
        } else {
          chunks.push({
            start: section.start,
            size: section.data.byteLength
          });
        }
      }
      for (let chunk of chunks) {
        chunk.data = new Uint8Array(chunk.size);
        for (let section of __privateGet(this, _sections)) {
          if (chunk.start <= section.start && section.start < chunk.start + chunk.size) {
            chunk.data.set(section.data, section.start - chunk.start);
          }
        }
        if (__privateGet(this, _chunked)) {
          __privateMethod(this, _writeDataIntoChunks, writeDataIntoChunks_fn).call(this, chunk.data, chunk.start);
          __privateMethod(this, _flushChunks, flushChunks_fn).call(this);
        } else {
          __privateGet(this, _target2).options.onData?.(chunk.data, chunk.start);
        }
      }
      __privateGet(this, _sections).length = 0;
    }
    finalize() {
      if (__privateGet(this, _chunked)) {
        __privateMethod(this, _flushChunks, flushChunks_fn).call(this, true);
      }
    }
  };
  _target2 = new WeakMap();
  _sections = new WeakMap();
  _chunked = new WeakMap();
  _chunkSize = new WeakMap();
  _chunks = new WeakMap();
  _writeDataIntoChunks = new WeakSet();
  writeDataIntoChunks_fn = function(data, position) {
    let chunkIndex = __privateGet(this, _chunks).findIndex((x) => x.start <= position && position < x.start + __privateGet(this, _chunkSize));
    if (chunkIndex === -1)
      chunkIndex = __privateMethod(this, _createChunk, createChunk_fn).call(this, position);
    let chunk = __privateGet(this, _chunks)[chunkIndex];
    let relativePosition = position - chunk.start;
    let toWrite = data.subarray(0, Math.min(__privateGet(this, _chunkSize) - relativePosition, data.byteLength));
    chunk.data.set(toWrite, relativePosition);
    let section = {
      start: relativePosition,
      end: relativePosition + toWrite.byteLength
    };
    __privateMethod(this, _insertSectionIntoChunk, insertSectionIntoChunk_fn).call(this, chunk, section);
    if (chunk.written[0].start === 0 && chunk.written[0].end === __privateGet(this, _chunkSize)) {
      chunk.shouldFlush = true;
    }
    if (__privateGet(this, _chunks).length > MAX_CHUNKS_AT_ONCE) {
      for (let i = 0; i < __privateGet(this, _chunks).length - 1; i++) {
        __privateGet(this, _chunks)[i].shouldFlush = true;
      }
      __privateMethod(this, _flushChunks, flushChunks_fn).call(this);
    }
    if (toWrite.byteLength < data.byteLength) {
      __privateMethod(this, _writeDataIntoChunks, writeDataIntoChunks_fn).call(this, data.subarray(toWrite.byteLength), position + toWrite.byteLength);
    }
  };
  _insertSectionIntoChunk = new WeakSet();
  insertSectionIntoChunk_fn = function(chunk, section) {
    let low = 0;
    let high = chunk.written.length - 1;
    let index = -1;
    while (low <= high) {
      let mid = Math.floor(low + (high - low + 1) / 2);
      if (chunk.written[mid].start <= section.start) {
        low = mid + 1;
        index = mid;
      } else {
        high = mid - 1;
      }
    }
    chunk.written.splice(index + 1, 0, section);
    if (index === -1 || chunk.written[index].end < section.start)
      index++;
    while (index < chunk.written.length - 1 && chunk.written[index].end >= chunk.written[index + 1].start) {
      chunk.written[index].end = Math.max(chunk.written[index].end, chunk.written[index + 1].end);
      chunk.written.splice(index + 1, 1);
    }
  };
  _createChunk = new WeakSet();
  createChunk_fn = function(includesPosition) {
    let start = Math.floor(includesPosition / __privateGet(this, _chunkSize)) * __privateGet(this, _chunkSize);
    let chunk = {
      start,
      data: new Uint8Array(__privateGet(this, _chunkSize)),
      written: [],
      shouldFlush: false
    };
    __privateGet(this, _chunks).push(chunk);
    __privateGet(this, _chunks).sort((a, b) => a.start - b.start);
    return __privateGet(this, _chunks).indexOf(chunk);
  };
  _flushChunks = new WeakSet();
  flushChunks_fn = function(force = false) {
    for (let i = 0; i < __privateGet(this, _chunks).length; i++) {
      let chunk = __privateGet(this, _chunks)[i];
      if (!chunk.shouldFlush && !force)
        continue;
      for (let section of chunk.written) {
        __privateGet(this, _target2).options.onData?.(
          chunk.data.subarray(section.start, section.end),
          chunk.start + section.start
        );
      }
      __privateGet(this, _chunks).splice(i--, 1);
    }
  };
  var FileSystemWritableFileStreamTargetWriter = class extends StreamTargetWriter {
    constructor(target) {
      super(new StreamTarget({
        onData: (data, position) => target.stream.write({
          type: "write",
          data,
          position
        }),
        chunked: true,
        chunkSize: target.options?.chunkSize
      }));
    }
  };

  // src/muxer.ts
  var GLOBAL_TIMESCALE = 1e3;
  var SUPPORTED_VIDEO_CODECS = ["avc", "hevc", "vp9", "av1"];
  var SUPPORTED_AUDIO_CODECS = ["aac", "opus"];
  var TIMESTAMP_OFFSET = 2082844800;
  var FIRST_TIMESTAMP_BEHAVIORS = ["strict", "offset", "cross-track-offset"];
  var _options, _writer, _ftypSize, _mdat, _videoTrack, _audioTrack, _creationTime, _finalizedChunks, _nextFragmentNumber, _videoSampleQueue, _audioSampleQueue, _finalized, _validateOptions, validateOptions_fn, _writeHeader, writeHeader_fn, _computeMoovSizeUpperBound, computeMoovSizeUpperBound_fn, _prepareTracks, prepareTracks_fn, _generateMpeg4AudioSpecificConfig, generateMpeg4AudioSpecificConfig_fn, _createSampleForTrack, createSampleForTrack_fn, _addSampleToTrack, addSampleToTrack_fn, _validateTimestamp, validateTimestamp_fn, _finalizeCurrentChunk, finalizeCurrentChunk_fn, _finalizeFragment, finalizeFragment_fn, _maybeFlushStreamingTargetWriter, maybeFlushStreamingTargetWriter_fn, _ensureNotFinalized, ensureNotFinalized_fn;
  var Muxer = class {
    constructor(options) {
      __privateAdd(this, _validateOptions);
      __privateAdd(this, _writeHeader);
      __privateAdd(this, _computeMoovSizeUpperBound);
      __privateAdd(this, _prepareTracks);
      // https://wiki.multimedia.cx/index.php/MPEG-4_Audio
      __privateAdd(this, _generateMpeg4AudioSpecificConfig);
      __privateAdd(this, _createSampleForTrack);
      __privateAdd(this, _addSampleToTrack);
      __privateAdd(this, _validateTimestamp);
      __privateAdd(this, _finalizeCurrentChunk);
      __privateAdd(this, _finalizeFragment);
      __privateAdd(this, _maybeFlushStreamingTargetWriter);
      __privateAdd(this, _ensureNotFinalized);
      __privateAdd(this, _options, void 0);
      __privateAdd(this, _writer, void 0);
      __privateAdd(this, _ftypSize, void 0);
      __privateAdd(this, _mdat, void 0);
      __privateAdd(this, _videoTrack, null);
      __privateAdd(this, _audioTrack, null);
      __privateAdd(this, _creationTime, Math.floor(Date.now() / 1e3) + TIMESTAMP_OFFSET);
      __privateAdd(this, _finalizedChunks, []);
      // Fields for fragmented MP4:
      __privateAdd(this, _nextFragmentNumber, 1);
      __privateAdd(this, _videoSampleQueue, []);
      __privateAdd(this, _audioSampleQueue, []);
      __privateAdd(this, _finalized, false);
      __privateMethod(this, _validateOptions, validateOptions_fn).call(this, options);
      options.video = deepClone(options.video);
      options.audio = deepClone(options.audio);
      options.fastStart = deepClone(options.fastStart);
      this.target = options.target;
      __privateSet(this, _options, {
        firstTimestampBehavior: "strict",
        ...options
      });
      if (options.target instanceof ArrayBufferTarget) {
        __privateSet(this, _writer, new ArrayBufferTargetWriter(options.target));
      } else if (options.target instanceof StreamTarget) {
        __privateSet(this, _writer, new StreamTargetWriter(options.target));
      } else if (options.target instanceof FileSystemWritableFileStreamTarget) {
        __privateSet(this, _writer, new FileSystemWritableFileStreamTargetWriter(options.target));
      } else {
        throw new Error(`Invalid target: ${options.target}`);
      }
      __privateMethod(this, _prepareTracks, prepareTracks_fn).call(this);
      __privateMethod(this, _writeHeader, writeHeader_fn).call(this);
    }
    addVideoChunk(sample, meta, timestamp, compositionTimeOffset) {
      if (!(sample instanceof EncodedVideoChunk)) {
        throw new TypeError("addVideoChunk's first argument (sample) must be of type EncodedVideoChunk.");
      }
      if (meta && typeof meta !== "object") {
        throw new TypeError("addVideoChunk's second argument (meta), when provided, must be an object.");
      }
      if (timestamp !== void 0 && (!Number.isFinite(timestamp) || timestamp < 0)) {
        throw new TypeError(
          "addVideoChunk's third argument (timestamp), when provided, must be a non-negative real number."
        );
      }
      if (compositionTimeOffset !== void 0 && !Number.isFinite(compositionTimeOffset)) {
        throw new TypeError(
          "addVideoChunk's fourth argument (compositionTimeOffset), when provided, must be a real number."
        );
      }
      let data = new Uint8Array(sample.byteLength);
      sample.copyTo(data);
      this.addVideoChunkRaw(
        data,
        sample.type,
        timestamp ?? sample.timestamp,
        sample.duration,
        meta,
        compositionTimeOffset
      );
    }
    addVideoChunkRaw(data, type, timestamp, duration, meta, compositionTimeOffset) {
      if (!(data instanceof Uint8Array)) {
        throw new TypeError("addVideoChunkRaw's first argument (data) must be an instance of Uint8Array.");
      }
      if (type !== "key" && type !== "delta") {
        throw new TypeError("addVideoChunkRaw's second argument (type) must be either 'key' or 'delta'.");
      }
      if (!Number.isFinite(timestamp) || timestamp < 0) {
        throw new TypeError("addVideoChunkRaw's third argument (timestamp) must be a non-negative real number.");
      }
      if (!Number.isFinite(duration) || duration < 0) {
        throw new TypeError("addVideoChunkRaw's fourth argument (duration) must be a non-negative real number.");
      }
      if (meta && typeof meta !== "object") {
        throw new TypeError("addVideoChunkRaw's fifth argument (meta), when provided, must be an object.");
      }
      if (compositionTimeOffset !== void 0 && !Number.isFinite(compositionTimeOffset)) {
        throw new TypeError(
          "addVideoChunkRaw's sixth argument (compositionTimeOffset), when provided, must be a real number."
        );
      }
      __privateMethod(this, _ensureNotFinalized, ensureNotFinalized_fn).call(this);
      if (!__privateGet(this, _options).video)
        throw new Error("No video track declared.");
      if (typeof __privateGet(this, _options).fastStart === "object" && __privateGet(this, _videoTrack).samples.length === __privateGet(this, _options).fastStart.expectedVideoChunks) {
        throw new Error(`Cannot add more video chunks than specified in 'fastStart' (${__privateGet(this, _options).fastStart.expectedVideoChunks}).`);
      }
      let videoSample = __privateMethod(this, _createSampleForTrack, createSampleForTrack_fn).call(this, __privateGet(this, _videoTrack), data, type, timestamp, duration, meta, compositionTimeOffset);
      if (__privateGet(this, _options).fastStart === "fragmented" && __privateGet(this, _audioTrack)) {
        while (__privateGet(this, _audioSampleQueue).length > 0 && __privateGet(this, _audioSampleQueue)[0].decodeTimestamp <= videoSample.decodeTimestamp) {
          let audioSample = __privateGet(this, _audioSampleQueue).shift();
          __privateMethod(this, _addSampleToTrack, addSampleToTrack_fn).call(this, __privateGet(this, _audioTrack), audioSample);
        }
        if (videoSample.decodeTimestamp <= __privateGet(this, _audioTrack).lastDecodeTimestamp) {
          __privateMethod(this, _addSampleToTrack, addSampleToTrack_fn).call(this, __privateGet(this, _videoTrack), videoSample);
        } else {
          __privateGet(this, _videoSampleQueue).push(videoSample);
        }
      } else {
        __privateMethod(this, _addSampleToTrack, addSampleToTrack_fn).call(this, __privateGet(this, _videoTrack), videoSample);
      }
    }
    addAudioChunk(sample, meta, timestamp) {
      if (!(sample instanceof EncodedAudioChunk)) {
        throw new TypeError("addAudioChunk's first argument (sample) must be of type EncodedAudioChunk.");
      }
      if (meta && typeof meta !== "object") {
        throw new TypeError("addAudioChunk's second argument (meta), when provided, must be an object.");
      }
      if (timestamp !== void 0 && (!Number.isFinite(timestamp) || timestamp < 0)) {
        throw new TypeError(
          "addAudioChunk's third argument (timestamp), when provided, must be a non-negative real number."
        );
      }
      let data = new Uint8Array(sample.byteLength);
      sample.copyTo(data);
      this.addAudioChunkRaw(data, sample.type, timestamp ?? sample.timestamp, sample.duration, meta);
    }
    addAudioChunkRaw(data, type, timestamp, duration, meta) {
      if (!(data instanceof Uint8Array)) {
        throw new TypeError("addAudioChunkRaw's first argument (data) must be an instance of Uint8Array.");
      }
      if (type !== "key" && type !== "delta") {
        throw new TypeError("addAudioChunkRaw's second argument (type) must be either 'key' or 'delta'.");
      }
      if (!Number.isFinite(timestamp) || timestamp < 0) {
        throw new TypeError("addAudioChunkRaw's third argument (timestamp) must be a non-negative real number.");
      }
      if (!Number.isFinite(duration) || duration < 0) {
        throw new TypeError("addAudioChunkRaw's fourth argument (duration) must be a non-negative real number.");
      }
      if (meta && typeof meta !== "object") {
        throw new TypeError("addAudioChunkRaw's fifth argument (meta), when provided, must be an object.");
      }
      __privateMethod(this, _ensureNotFinalized, ensureNotFinalized_fn).call(this);
      if (!__privateGet(this, _options).audio)
        throw new Error("No audio track declared.");
      if (typeof __privateGet(this, _options).fastStart === "object" && __privateGet(this, _audioTrack).samples.length === __privateGet(this, _options).fastStart.expectedAudioChunks) {
        throw new Error(`Cannot add more audio chunks than specified in 'fastStart' (${__privateGet(this, _options).fastStart.expectedAudioChunks}).`);
      }
      let audioSample = __privateMethod(this, _createSampleForTrack, createSampleForTrack_fn).call(this, __privateGet(this, _audioTrack), data, type, timestamp, duration, meta);
      if (__privateGet(this, _options).fastStart === "fragmented" && __privateGet(this, _videoTrack)) {
        while (__privateGet(this, _videoSampleQueue).length > 0 && __privateGet(this, _videoSampleQueue)[0].decodeTimestamp <= audioSample.decodeTimestamp) {
          let videoSample = __privateGet(this, _videoSampleQueue).shift();
          __privateMethod(this, _addSampleToTrack, addSampleToTrack_fn).call(this, __privateGet(this, _videoTrack), videoSample);
        }
        if (audioSample.decodeTimestamp <= __privateGet(this, _videoTrack).lastDecodeTimestamp) {
          __privateMethod(this, _addSampleToTrack, addSampleToTrack_fn).call(this, __privateGet(this, _audioTrack), audioSample);
        } else {
          __privateGet(this, _audioSampleQueue).push(audioSample);
        }
      } else {
        __privateMethod(this, _addSampleToTrack, addSampleToTrack_fn).call(this, __privateGet(this, _audioTrack), audioSample);
      }
    }
    /** Finalizes the file, making it ready for use. Must be called after all video and audio chunks have been added. */
    finalize() {
      if (__privateGet(this, _finalized)) {
        throw new Error("Cannot finalize a muxer more than once.");
      }
      if (__privateGet(this, _options).fastStart === "fragmented") {
        for (let videoSample of __privateGet(this, _videoSampleQueue))
          __privateMethod(this, _addSampleToTrack, addSampleToTrack_fn).call(this, __privateGet(this, _videoTrack), videoSample);
        for (let audioSample of __privateGet(this, _audioSampleQueue))
          __privateMethod(this, _addSampleToTrack, addSampleToTrack_fn).call(this, __privateGet(this, _audioTrack), audioSample);
        __privateMethod(this, _finalizeFragment, finalizeFragment_fn).call(this, false);
      } else {
        if (__privateGet(this, _videoTrack))
          __privateMethod(this, _finalizeCurrentChunk, finalizeCurrentChunk_fn).call(this, __privateGet(this, _videoTrack));
        if (__privateGet(this, _audioTrack))
          __privateMethod(this, _finalizeCurrentChunk, finalizeCurrentChunk_fn).call(this, __privateGet(this, _audioTrack));
      }
      let tracks = [__privateGet(this, _videoTrack), __privateGet(this, _audioTrack)].filter(Boolean);
      if (__privateGet(this, _options).fastStart === "in-memory") {
        let mdatSize;
        for (let i = 0; i < 2; i++) {
          let movieBox2 = moov(tracks, __privateGet(this, _creationTime));
          let movieBoxSize = __privateGet(this, _writer).measureBox(movieBox2);
          mdatSize = __privateGet(this, _writer).measureBox(__privateGet(this, _mdat));
          let currentChunkPos = __privateGet(this, _writer).pos + movieBoxSize + mdatSize;
          for (let chunk of __privateGet(this, _finalizedChunks)) {
            chunk.offset = currentChunkPos;
            for (let { data } of chunk.samples) {
              currentChunkPos += data.byteLength;
              mdatSize += data.byteLength;
            }
          }
          if (currentChunkPos < 2 ** 32)
            break;
          if (mdatSize >= 2 ** 32)
            __privateGet(this, _mdat).largeSize = true;
        }
        let movieBox = moov(tracks, __privateGet(this, _creationTime));
        __privateGet(this, _writer).writeBox(movieBox);
        __privateGet(this, _mdat).size = mdatSize;
        __privateGet(this, _writer).writeBox(__privateGet(this, _mdat));
        for (let chunk of __privateGet(this, _finalizedChunks)) {
          for (let sample of chunk.samples) {
            __privateGet(this, _writer).write(sample.data);
            sample.data = null;
          }
        }
      } else if (__privateGet(this, _options).fastStart === "fragmented") {
        let startPos = __privateGet(this, _writer).pos;
        let mfraBox = mfra(tracks);
        __privateGet(this, _writer).writeBox(mfraBox);
        let mfraBoxSize = __privateGet(this, _writer).pos - startPos;
        __privateGet(this, _writer).seek(__privateGet(this, _writer).pos - 4);
        __privateGet(this, _writer).writeU32(mfraBoxSize);
      } else {
        let mdatPos = __privateGet(this, _writer).offsets.get(__privateGet(this, _mdat));
        let mdatSize = __privateGet(this, _writer).pos - mdatPos;
        __privateGet(this, _mdat).size = mdatSize;
        __privateGet(this, _mdat).largeSize = mdatSize >= 2 ** 32;
        __privateGet(this, _writer).patchBox(__privateGet(this, _mdat));
        let movieBox = moov(tracks, __privateGet(this, _creationTime));
        if (typeof __privateGet(this, _options).fastStart === "object") {
          __privateGet(this, _writer).seek(__privateGet(this, _ftypSize));
          __privateGet(this, _writer).writeBox(movieBox);
          let remainingBytes = mdatPos - __privateGet(this, _writer).pos;
          __privateGet(this, _writer).writeBox(free(remainingBytes));
        } else {
          __privateGet(this, _writer).writeBox(movieBox);
        }
      }
      __privateMethod(this, _maybeFlushStreamingTargetWriter, maybeFlushStreamingTargetWriter_fn).call(this);
      __privateGet(this, _writer).finalize();
      __privateSet(this, _finalized, true);
    }
  };
  _options = new WeakMap();
  _writer = new WeakMap();
  _ftypSize = new WeakMap();
  _mdat = new WeakMap();
  _videoTrack = new WeakMap();
  _audioTrack = new WeakMap();
  _creationTime = new WeakMap();
  _finalizedChunks = new WeakMap();
  _nextFragmentNumber = new WeakMap();
  _videoSampleQueue = new WeakMap();
  _audioSampleQueue = new WeakMap();
  _finalized = new WeakMap();
  _validateOptions = new WeakSet();
  validateOptions_fn = function(options) {
    if (typeof options !== "object") {
      throw new TypeError("The muxer requires an options object to be passed to its constructor.");
    }
    if (!(options.target instanceof Target)) {
      throw new TypeError("The target must be provided and an instance of Target.");
    }
    if (options.video) {
      if (!SUPPORTED_VIDEO_CODECS.includes(options.video.codec)) {
        throw new TypeError(`Unsupported video codec: ${options.video.codec}`);
      }
      if (!Number.isInteger(options.video.width) || options.video.width <= 0) {
        throw new TypeError(`Invalid video width: ${options.video.width}. Must be a positive integer.`);
      }
      if (!Number.isInteger(options.video.height) || options.video.height <= 0) {
        throw new TypeError(`Invalid video height: ${options.video.height}. Must be a positive integer.`);
      }
      const videoRotation = options.video.rotation;
      if (typeof videoRotation === "number" && ![0, 90, 180, 270].includes(videoRotation)) {
        throw new TypeError(`Invalid video rotation: ${videoRotation}. Has to be 0, 90, 180 or 270.`);
      } else if (Array.isArray(videoRotation) && (videoRotation.length !== 9 || videoRotation.some((value) => typeof value !== "number"))) {
        throw new TypeError(`Invalid video transformation matrix: ${videoRotation.join()}`);
      }
      if (options.video.frameRate !== void 0 && (!Number.isInteger(options.video.frameRate) || options.video.frameRate <= 0)) {
        throw new TypeError(
          `Invalid video frame rate: ${options.video.frameRate}. Must be a positive integer.`
        );
      }
    }
    if (options.audio) {
      if (!SUPPORTED_AUDIO_CODECS.includes(options.audio.codec)) {
        throw new TypeError(`Unsupported audio codec: ${options.audio.codec}`);
      }
      if (!Number.isInteger(options.audio.numberOfChannels) || options.audio.numberOfChannels <= 0) {
        throw new TypeError(
          `Invalid number of audio channels: ${options.audio.numberOfChannels}. Must be a positive integer.`
        );
      }
      if (!Number.isInteger(options.audio.sampleRate) || options.audio.sampleRate <= 0) {
        throw new TypeError(
          `Invalid audio sample rate: ${options.audio.sampleRate}. Must be a positive integer.`
        );
      }
    }
    if (options.firstTimestampBehavior && !FIRST_TIMESTAMP_BEHAVIORS.includes(options.firstTimestampBehavior)) {
      throw new TypeError(`Invalid first timestamp behavior: ${options.firstTimestampBehavior}`);
    }
    if (typeof options.fastStart === "object") {
      if (options.video) {
        if (options.fastStart.expectedVideoChunks === void 0) {
          throw new TypeError(`'fastStart' is an object but is missing property 'expectedVideoChunks'.`);
        } else if (!Number.isInteger(options.fastStart.expectedVideoChunks) || options.fastStart.expectedVideoChunks < 0) {
          throw new TypeError(`'expectedVideoChunks' must be a non-negative integer.`);
        }
      }
      if (options.audio) {
        if (options.fastStart.expectedAudioChunks === void 0) {
          throw new TypeError(`'fastStart' is an object but is missing property 'expectedAudioChunks'.`);
        } else if (!Number.isInteger(options.fastStart.expectedAudioChunks) || options.fastStart.expectedAudioChunks < 0) {
          throw new TypeError(`'expectedAudioChunks' must be a non-negative integer.`);
        }
      }
    } else if (![false, "in-memory", "fragmented"].includes(options.fastStart)) {
      throw new TypeError(`'fastStart' option must be false, 'in-memory', 'fragmented' or an object.`);
    }
    if (options.minFragmentDuration !== void 0 && (!Number.isFinite(options.minFragmentDuration) || options.minFragmentDuration < 0)) {
      throw new TypeError(`'minFragmentDuration' must be a non-negative number.`);
    }
  };
  _writeHeader = new WeakSet();
  writeHeader_fn = function() {
    __privateGet(this, _writer).writeBox(ftyp({
      holdsAvc: __privateGet(this, _options).video?.codec === "avc",
      fragmented: __privateGet(this, _options).fastStart === "fragmented"
    }));
    __privateSet(this, _ftypSize, __privateGet(this, _writer).pos);
    if (__privateGet(this, _options).fastStart === "in-memory") {
      __privateSet(this, _mdat, mdat(false));
    } else if (__privateGet(this, _options).fastStart === "fragmented") {
    } else {
      if (typeof __privateGet(this, _options).fastStart === "object") {
        let moovSizeUpperBound = __privateMethod(this, _computeMoovSizeUpperBound, computeMoovSizeUpperBound_fn).call(this);
        __privateGet(this, _writer).seek(__privateGet(this, _writer).pos + moovSizeUpperBound);
      }
      __privateSet(this, _mdat, mdat(true));
      __privateGet(this, _writer).writeBox(__privateGet(this, _mdat));
    }
    __privateMethod(this, _maybeFlushStreamingTargetWriter, maybeFlushStreamingTargetWriter_fn).call(this);
  };
  _computeMoovSizeUpperBound = new WeakSet();
  computeMoovSizeUpperBound_fn = function() {
    if (typeof __privateGet(this, _options).fastStart !== "object")
      return;
    let upperBound = 0;
    let sampleCounts = [
      __privateGet(this, _options).fastStart.expectedVideoChunks,
      __privateGet(this, _options).fastStart.expectedAudioChunks
    ];
    for (let n of sampleCounts) {
      if (!n)
        continue;
      upperBound += (4 + 4) * Math.ceil(2 / 3 * n);
      upperBound += 4 * n;
      upperBound += (4 + 4 + 4) * Math.ceil(2 / 3 * n);
      upperBound += 4 * n;
      upperBound += 8 * n;
    }
    upperBound += 4096;
    return upperBound;
  };
  _prepareTracks = new WeakSet();
  prepareTracks_fn = function() {
    if (__privateGet(this, _options).video) {
      __privateSet(this, _videoTrack, {
        id: 1,
        info: {
          type: "video",
          codec: __privateGet(this, _options).video.codec,
          width: __privateGet(this, _options).video.width,
          height: __privateGet(this, _options).video.height,
          rotation: __privateGet(this, _options).video.rotation ?? 0,
          decoderConfig: null
        },
        // The fallback contains many common frame rates as factors
        timescale: __privateGet(this, _options).video.frameRate ?? 57600,
        samples: [],
        finalizedChunks: [],
        currentChunk: null,
        firstDecodeTimestamp: void 0,
        lastDecodeTimestamp: -1,
        timeToSampleTable: [],
        compositionTimeOffsetTable: [],
        lastTimescaleUnits: null,
        lastSample: null,
        compactlyCodedChunkTable: []
      });
    }
    if (__privateGet(this, _options).audio) {
      __privateSet(this, _audioTrack, {
        id: __privateGet(this, _options).video ? 2 : 1,
        info: {
          type: "audio",
          codec: __privateGet(this, _options).audio.codec,
          numberOfChannels: __privateGet(this, _options).audio.numberOfChannels,
          sampleRate: __privateGet(this, _options).audio.sampleRate,
          decoderConfig: null
        },
        timescale: __privateGet(this, _options).audio.sampleRate,
        samples: [],
        finalizedChunks: [],
        currentChunk: null,
        firstDecodeTimestamp: void 0,
        lastDecodeTimestamp: -1,
        timeToSampleTable: [],
        compositionTimeOffsetTable: [],
        lastTimescaleUnits: null,
        lastSample: null,
        compactlyCodedChunkTable: []
      });
      if (__privateGet(this, _options).audio.codec === "aac") {
        let guessedCodecPrivate = __privateMethod(this, _generateMpeg4AudioSpecificConfig, generateMpeg4AudioSpecificConfig_fn).call(
          this,
          2,
          // Object type for AAC-LC, since it's the most common
          __privateGet(this, _options).audio.sampleRate,
          __privateGet(this, _options).audio.numberOfChannels
        );
        __privateGet(this, _audioTrack).info.decoderConfig = {
          codec: __privateGet(this, _options).audio.codec,
          description: guessedCodecPrivate,
          numberOfChannels: __privateGet(this, _options).audio.numberOfChannels,
          sampleRate: __privateGet(this, _options).audio.sampleRate
        };
      }
    }
  };
  _generateMpeg4AudioSpecificConfig = new WeakSet();
  generateMpeg4AudioSpecificConfig_fn = function(objectType, sampleRate, numberOfChannels) {
    let frequencyIndices = [96e3, 88200, 64e3, 48e3, 44100, 32e3, 24e3, 22050, 16e3, 12e3, 11025, 8e3, 7350];
    let frequencyIndex = frequencyIndices.indexOf(sampleRate);
    let channelConfig = numberOfChannels;
    let configBits = "";
    configBits += objectType.toString(2).padStart(5, "0");
    configBits += frequencyIndex.toString(2).padStart(4, "0");
    if (frequencyIndex === 15)
      configBits += sampleRate.toString(2).padStart(24, "0");
    configBits += channelConfig.toString(2).padStart(4, "0");
    let paddingLength = Math.ceil(configBits.length / 8) * 8;
    configBits = configBits.padEnd(paddingLength, "0");
    let configBytes = new Uint8Array(configBits.length / 8);
    for (let i = 0; i < configBits.length; i += 8) {
      configBytes[i / 8] = parseInt(configBits.slice(i, i + 8), 2);
    }
    return configBytes;
  };
  _createSampleForTrack = new WeakSet();
  createSampleForTrack_fn = function(track, data, type, timestamp, duration, meta, compositionTimeOffset) {
    let presentationTimestampInSeconds = timestamp / 1e6;
    let decodeTimestampInSeconds = (timestamp - (compositionTimeOffset ?? 0)) / 1e6;
    let durationInSeconds = duration / 1e6;
    let adjusted = __privateMethod(this, _validateTimestamp, validateTimestamp_fn).call(this, presentationTimestampInSeconds, decodeTimestampInSeconds, track);
    presentationTimestampInSeconds = adjusted.presentationTimestamp;
    decodeTimestampInSeconds = adjusted.decodeTimestamp;
    if (meta?.decoderConfig) {
      if (track.info.decoderConfig === null) {
        track.info.decoderConfig = meta.decoderConfig;
      } else {
        Object.assign(track.info.decoderConfig, meta.decoderConfig);
      }
    }
    let sample = {
      presentationTimestamp: presentationTimestampInSeconds,
      decodeTimestamp: decodeTimestampInSeconds,
      duration: durationInSeconds,
      data,
      size: data.byteLength,
      type,
      // Will be refined once the next sample comes in
      timescaleUnitsToNextSample: intoTimescale(durationInSeconds, track.timescale)
    };
    return sample;
  };
  _addSampleToTrack = new WeakSet();
  addSampleToTrack_fn = function(track, sample) {
    if (__privateGet(this, _options).fastStart !== "fragmented") {
      track.samples.push(sample);
    }
    const sampleCompositionTimeOffset = intoTimescale(sample.presentationTimestamp - sample.decodeTimestamp, track.timescale);
    if (track.lastTimescaleUnits !== null) {
      let timescaleUnits = intoTimescale(sample.decodeTimestamp, track.timescale, false);
      let delta = Math.round(timescaleUnits - track.lastTimescaleUnits);
      track.lastTimescaleUnits += delta;
      track.lastSample.timescaleUnitsToNextSample = delta;
      if (__privateGet(this, _options).fastStart !== "fragmented") {
        let lastTableEntry = last(track.timeToSampleTable);
        if (lastTableEntry.sampleCount === 1) {
          lastTableEntry.sampleDelta = delta;
          lastTableEntry.sampleCount++;
        } else if (lastTableEntry.sampleDelta === delta) {
          lastTableEntry.sampleCount++;
        } else {
          lastTableEntry.sampleCount--;
          track.timeToSampleTable.push({
            sampleCount: 2,
            sampleDelta: delta
          });
        }
        const lastCompositionTimeOffsetTableEntry = last(track.compositionTimeOffsetTable);
        if (lastCompositionTimeOffsetTableEntry.sampleCompositionTimeOffset === sampleCompositionTimeOffset) {
          lastCompositionTimeOffsetTableEntry.sampleCount++;
        } else {
          track.compositionTimeOffsetTable.push({
            sampleCount: 1,
            sampleCompositionTimeOffset
          });
        }
      }
    } else {
      track.lastTimescaleUnits = 0;
      if (__privateGet(this, _options).fastStart !== "fragmented") {
        track.timeToSampleTable.push({
          sampleCount: 1,
          sampleDelta: intoTimescale(sample.duration, track.timescale)
        });
        track.compositionTimeOffsetTable.push({
          sampleCount: 1,
          sampleCompositionTimeOffset
        });
      }
    }
    track.lastSample = sample;
    let beginNewChunk = false;
    if (!track.currentChunk) {
      beginNewChunk = true;
    } else {
      let currentChunkDuration = sample.presentationTimestamp - track.currentChunk.startTimestamp;
      if (__privateGet(this, _options).fastStart === "fragmented") {
        let mostImportantTrack = __privateGet(this, _videoTrack) ?? __privateGet(this, _audioTrack);
        const chunkDuration = __privateGet(this, _options).minFragmentDuration ?? 1;
        if (track === mostImportantTrack && sample.type === "key" && currentChunkDuration >= chunkDuration) {
          beginNewChunk = true;
          __privateMethod(this, _finalizeFragment, finalizeFragment_fn).call(this);
        }
      } else {
        beginNewChunk = currentChunkDuration >= 0.5;
      }
    }
    if (beginNewChunk) {
      if (track.currentChunk) {
        __privateMethod(this, _finalizeCurrentChunk, finalizeCurrentChunk_fn).call(this, track);
      }
      track.currentChunk = {
        startTimestamp: sample.presentationTimestamp,
        samples: []
      };
    }
    track.currentChunk.samples.push(sample);
  };
  _validateTimestamp = new WeakSet();
  validateTimestamp_fn = function(presentationTimestamp, decodeTimestamp, track) {
    const strictTimestampBehavior = __privateGet(this, _options).firstTimestampBehavior === "strict";
    const noLastDecodeTimestamp = track.lastDecodeTimestamp === -1;
    const timestampNonZero = decodeTimestamp !== 0;
    if (strictTimestampBehavior && noLastDecodeTimestamp && timestampNonZero) {
      throw new Error(
        `The first chunk for your media track must have a timestamp of 0 (received DTS=${decodeTimestamp}).Non-zero first timestamps are often caused by directly piping frames or audio data from a MediaStreamTrack into the encoder. Their timestamps are typically relative to the age of thedocument, which is probably what you want.

If you want to offset all timestamps of a track such that the first one is zero, set firstTimestampBehavior: 'offset' in the options.
`
      );
    } else if (__privateGet(this, _options).firstTimestampBehavior === "offset" || __privateGet(this, _options).firstTimestampBehavior === "cross-track-offset") {
      if (track.firstDecodeTimestamp === void 0) {
        track.firstDecodeTimestamp = decodeTimestamp;
      }
      let baseDecodeTimestamp;
      if (__privateGet(this, _options).firstTimestampBehavior === "offset") {
        baseDecodeTimestamp = track.firstDecodeTimestamp;
      } else {
        baseDecodeTimestamp = Math.min(
          __privateGet(this, _videoTrack)?.firstDecodeTimestamp ?? Infinity,
          __privateGet(this, _audioTrack)?.firstDecodeTimestamp ?? Infinity
        );
      }
      decodeTimestamp -= baseDecodeTimestamp;
      presentationTimestamp -= baseDecodeTimestamp;
    }
    if (decodeTimestamp < track.lastDecodeTimestamp) {
      throw new Error(
        `Timestamps must be monotonically increasing (DTS went from ${track.lastDecodeTimestamp * 1e6} to ${decodeTimestamp * 1e6}).`
      );
    }
    track.lastDecodeTimestamp = decodeTimestamp;
    return { presentationTimestamp, decodeTimestamp };
  };
  _finalizeCurrentChunk = new WeakSet();
  finalizeCurrentChunk_fn = function(track) {
    if (__privateGet(this, _options).fastStart === "fragmented") {
      throw new Error("Can't finalize individual chunks if 'fastStart' is set to 'fragmented'.");
    }
    if (!track.currentChunk)
      return;
    track.finalizedChunks.push(track.currentChunk);
    __privateGet(this, _finalizedChunks).push(track.currentChunk);
    if (track.compactlyCodedChunkTable.length === 0 || last(track.compactlyCodedChunkTable).samplesPerChunk !== track.currentChunk.samples.length) {
      track.compactlyCodedChunkTable.push({
        firstChunk: track.finalizedChunks.length,
        // 1-indexed
        samplesPerChunk: track.currentChunk.samples.length
      });
    }
    if (__privateGet(this, _options).fastStart === "in-memory") {
      track.currentChunk.offset = 0;
      return;
    }
    track.currentChunk.offset = __privateGet(this, _writer).pos;
    for (let sample of track.currentChunk.samples) {
      __privateGet(this, _writer).write(sample.data);
      sample.data = null;
    }
    __privateMethod(this, _maybeFlushStreamingTargetWriter, maybeFlushStreamingTargetWriter_fn).call(this);
  };
  _finalizeFragment = new WeakSet();
  finalizeFragment_fn = function(flushStreamingWriter = true) {
    if (__privateGet(this, _options).fastStart !== "fragmented") {
      throw new Error("Can't finalize a fragment unless 'fastStart' is set to 'fragmented'.");
    }
    let tracks = [__privateGet(this, _videoTrack), __privateGet(this, _audioTrack)].filter((track) => track && track.currentChunk);
    if (tracks.length === 0)
      return;
    let fragmentNumber = __privateWrapper(this, _nextFragmentNumber)._++;
    if (fragmentNumber === 1) {
      let movieBox = moov(tracks, __privateGet(this, _creationTime), true);
      __privateGet(this, _writer).writeBox(movieBox);
    }
    let moofOffset = __privateGet(this, _writer).pos;
    let moofBox = moof(fragmentNumber, tracks);
    __privateGet(this, _writer).writeBox(moofBox);
    {
      let mdatBox = mdat(false);
      let totalTrackSampleSize = 0;
      for (let track of tracks) {
        for (let sample of track.currentChunk.samples) {
          totalTrackSampleSize += sample.size;
        }
      }
      let mdatSize = __privateGet(this, _writer).measureBox(mdatBox) + totalTrackSampleSize;
      if (mdatSize >= 2 ** 32) {
        mdatBox.largeSize = true;
        mdatSize = __privateGet(this, _writer).measureBox(mdatBox) + totalTrackSampleSize;
      }
      mdatBox.size = mdatSize;
      __privateGet(this, _writer).writeBox(mdatBox);
    }
    for (let track of tracks) {
      track.currentChunk.offset = __privateGet(this, _writer).pos;
      track.currentChunk.moofOffset = moofOffset;
      for (let sample of track.currentChunk.samples) {
        __privateGet(this, _writer).write(sample.data);
        sample.data = null;
      }
    }
    let endPos = __privateGet(this, _writer).pos;
    __privateGet(this, _writer).seek(__privateGet(this, _writer).offsets.get(moofBox));
    let newMoofBox = moof(fragmentNumber, tracks);
    __privateGet(this, _writer).writeBox(newMoofBox);
    __privateGet(this, _writer).seek(endPos);
    for (let track of tracks) {
      track.finalizedChunks.push(track.currentChunk);
      __privateGet(this, _finalizedChunks).push(track.currentChunk);
      track.currentChunk = null;
    }
    if (flushStreamingWriter) {
      __privateMethod(this, _maybeFlushStreamingTargetWriter, maybeFlushStreamingTargetWriter_fn).call(this);
    }
  };
  _maybeFlushStreamingTargetWriter = new WeakSet();
  maybeFlushStreamingTargetWriter_fn = function() {
    if (__privateGet(this, _writer) instanceof StreamTargetWriter) {
      __privateGet(this, _writer).flush();
    }
  };
  _ensureNotFinalized = new WeakSet();
  ensureNotFinalized_fn = function() {
    if (__privateGet(this, _finalized)) {
      throw new Error("Cannot add new video or audio chunks after the file has been finalized.");
    }
  };
  return __toCommonJS(src_exports);
})();
if (typeof module === "object" && typeof module.exports === "object") Object.assign(module.exports, Mp4Muxer)
