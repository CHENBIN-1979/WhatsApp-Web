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
    } catch (e) { /* 页面切换瞬间选择器可能落空 */ }
  }

  setInterval(poll, 600);
  poll();
})();
