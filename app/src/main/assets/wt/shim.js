(function () {
  'use strict';
  // chrome.* 兼容层：让 whatsapp-translate-extension 的 background.js / content.js /
  // popup.js 在 Android WebView 里原样运行。后端是 window.WTNative（Kotlin WtBridge）。
  if (window.__wtInjected) return;
  window.__wtInjected = true;
  var N = window.WTNative;
  if (!N) return;

  // ---------------- fetch 桥（跨域走原生，绕 CORS） ----------------
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  var fid = 0;
  var pending = new Map();

  function makeResponse(res) {
    var bodyText = res.body == null ? '' : String(res.body);
    return {
      ok: !!res.ok,
      status: res.status || 0,
      statusText: res.statusText || '',
      headers: { get: function (k) { return (res.headers || {})[String(k).toLowerCase()] || null; } },
      text: async function () { return bodyText; },
      json: async function () { return JSON.parse(bodyText); },
      arrayBuffer: async function () { return new TextEncoder().encode(bodyText).buffer; }
    };
  }

  window.__wtFetchDone = function (id, json) {
    var p = pending.get(id);
    if (!p) return; // 已 abort，结果作废
    pending.delete(id);
    var res;
    try { res = JSON.parse(json); } catch (e) { return p.reject(new Error('桥返回解析失败')); }
    if (res.ok === false && !res.status) p.reject(new Error(res.error || '网络请求失败'));
    else p.resolve(makeResponse(res));
  };

  window.fetch = function (url, opts) {
    opts = opts || {};
    var u = null;
    try { u = new URL(url, location.href); } catch (e) {}
    var sameOrigin = u && location.origin !== 'null' && u.origin === location.origin;
    // Meta 自家 CDN（静态资源/voip WASM/媒体）都带 CORS 头，且多为二进制：
    // 走原生 fetch。桥按文本读响应，100MB 级 WASM 走桥既损坏又 OOM（实测崩溃）。
    // 只有第三方翻译 API（可能缺 CORS）才值得绕原生桥。
    var metaHost = u && /(^|\.)(whatsapp\.net|whatsapp\.com|wa\.me|fbcdn\.net|facebook\.net|messenger\.com|instagram\.com)$/.test(u.hostname);
    if (!sameOrigin && !metaHost && N.wtFetch) {
      return new Promise(function (resolve, reject) {
        if (opts.signal && opts.signal.aborted) {
          return reject(new DOMException('Aborted', 'AbortError'));
        }
        var id = ++fid;
        pending.set(id, { resolve: resolve, reject: reject });
        if (opts.signal) {
          opts.signal.addEventListener('abort', function () {
            if (pending.delete(id)) {
              reject(new DOMException('Aborted', 'AbortError'));
              try { N.wtFetchCancel(id); } catch (e) {}
            }
          });
        }
        var headers = {};
        try {
          var h = opts.headers;
          if (h) {
            if (typeof Headers !== 'undefined' && h instanceof Headers) {
              h.forEach(function (v, k) { headers[k] = v; });
            } else if (Array.isArray(h)) {
              h.forEach(function (pair) { headers[pair[0]] = pair[1]; });
            } else {
              for (var k2 in h) headers[k2] = String(h[k2]);
            }
          }
        } catch (e) {}
        N.wtLog('shim: fetch#' + id + ' -> ' + u.href);
        N.wtFetch(id, JSON.stringify({
          url: u.href,
          method: (opts.method || 'GET').toUpperCase(),
          headers: headers,
          body: opts.body == null ? null : String(opts.body)
        }));
      });
    }
    if (nativeFetch) return nativeFetch(url, opts);
    return Promise.reject(new Error('fetch 不可用'));
  };

  // ---------------- storage（SharedPreferences 后端，同步读） ----------------
  function normalizeKeys(keys) {
    if (keys == null) return null;
    if (typeof keys === 'string') return [keys];
    if (Array.isArray(keys)) return keys.slice();
    if (typeof keys === 'object') return Object.keys(keys); // {key:default} 形态
    return null;
  }

  function storageGetRaw(keys) {
    var list = normalizeKeys(keys);
    var got = JSON.parse(N.storageGet(list ? JSON.stringify(list) : 'null'));
    // {key: default} 形态：缺的键回填默认值
    if (keys && typeof keys === 'object' && !Array.isArray(keys)) {
      for (var k in keys) if (!(k in got)) got[k] = keys[k];
    }
    return got;
  }

  var storage = {
    get: function (keys, cb) {
      var v;
      try {
        v = storageGetRaw(keys);
      } catch (e) {
        if (typeof cb === 'function') { cb({}); return; }
        return Promise.reject(e);
      }
      if (typeof cb === 'function') { cb(v); return; }
      return Promise.resolve(v);
    },
    set: function (items, cb) {
      N.storageSet(JSON.stringify(items || {}));
      if (typeof cb === 'function') cb();
    },
    remove: function (keys, cb) {
      var list = normalizeKeys(keys);
      N.storageRemove(list ? JSON.stringify(list) : 'null');
      if (typeof cb === 'function') cb();
    },
    clear: function (cb) {
      N.storageRemove('null');
      if (typeof cb === 'function') cb();
    }
  };

  // ---------------- runtime（同页消息分发，background.js 就在本页运行） ----------------
  var msgListeners = [];
  var runtime = {
    lastError: undefined,
    onMessage: {
      addListener: function (f) { msgListeners.push(f); }
    },
    sendMessage: function (msg, cb) {
      // 扩展语义：异步派发；监听器返回 true = 稍后 sendResponse
      setTimeout(function () {
        var responded = false;
        function sendResponse(r) {
          responded = true;
          if (typeof cb === 'function') cb(r);
        }
        for (var i = 0; i < msgListeners.length; i++) {
          try {
            var keep = msgListeners[i](msg, { id: 'wt-webview', url: location.href }, sendResponse);
            if (keep === true || (keep && typeof keep.then === 'function')) return;
          } catch (e) {}
        }
        if (!responded && typeof cb === 'function') {
          runtime.lastError = { message: '无接收方' };
          try { cb(); } finally { runtime.lastError = undefined; }
        }
      }, 0);
    }
  };

  // ---------------- onChanged 广播（原生调进来） ----------------
  var changeListeners = [];
  window.__wtStorageChanged = function (diffJson) {
    var diff;
    try { diff = JSON.parse(diffJson); } catch (e) { return; }
    changeListeners.slice().forEach(function (f) {
      try { f(diff, 'local'); } catch (e) {}
    });
  };

  window.chrome = {
    storage: {
      local: storage,
      onChanged: {
        addListener: function (f) { changeListeners.push(f); },
        removeListener: function (f) {
          var i = changeListeners.indexOf(f);
          if (i >= 0) changeListeners.splice(i, 1);
        }
      }
    },
    runtime: runtime
  };
})();
