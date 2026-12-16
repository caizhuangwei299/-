/* 通用工具：DOM、转义、格式化、存储缓存、图标 */
(function (X) {
  'use strict';

  const U = {};

  U.$ = (sel, root) => (root || document).querySelector(sel);
  U.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  U.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  };

  U.pad2 = n => String(n).padStart(2, '0');

  /* 分 -> ¥x.xx */
  U.yuan = function (cents, symbol) {
    if (cents === null || cents === undefined || cents === '') return '-';
    const n = Number(cents);
    if (!isFinite(n)) return '-';
    return (symbol === false ? '' : '¥') + (n / 100).toFixed(2);
  };

  /* 元（可能是字符串）-> ¥x.xx，原样保留两位小数 */
  U.yuanText = function (v) {
    if (v === null || v === undefined || v === '') return '-';
    const n = Number(v);
    if (!isFinite(n)) return '¥' + U.esc(v);
    return '¥' + n.toFixed(2);
  };

  /* Unix 秒 -> YYYY-MM-DD HH:mm */
  U.time = function (sec, withSeconds) {
    const n = Number(sec);
    if (!n) return '-';
    const d = new Date(n * 1000);
    if (isNaN(d.getTime())) return '-';
    let s = d.getFullYear() + '-' + U.pad2(d.getMonth() + 1) + '-' + U.pad2(d.getDate()) +
      ' ' + U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes());
    if (withSeconds) s += ':' + U.pad2(d.getSeconds());
    return s;
  };

  U.timeShort = function (sec) {
    const n = Number(sec);
    if (!n) return '-';
    const d = new Date(n * 1000);
    if (isNaN(d.getTime())) return '-';
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    return (sameYear ? '' : d.getFullYear() + '-') + U.pad2(d.getMonth() + 1) + '-' + U.pad2(d.getDate()) +
      ' ' + U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes());
  };

  U.ms = function (ms) {
    if (ms === null || ms === undefined) return '-';
    if (ms < 1000) return Math.round(ms) + 'ms';
    return (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + 's';
  };

  U.debounce = function (fn, wait) {
    let t = null;
    return function () {
      const args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(ctx, args), wait);
    };
  };

  U.throttle = function (fn, wait) {
    let last = 0, t = null, lastArgs = null;
    return function () {
      const now = Date.now();
      lastArgs = arguments;
      const ctx = this;
      if (now - last >= wait) { last = now; fn.apply(ctx, lastArgs); }
      else if (!t) {
        t = setTimeout(() => { t = null; last = Date.now(); fn.apply(ctx, lastArgs); }, wait - (now - last));
      }
    };
  };

  /* 图片地址：兼容相对路径与完整 URL */
  U.imgUrl = function (url) {
    if (!url) return '';
    const u = String(url).trim();
    if (!u) return '';
    if (/^(https?:)?\/\//i.test(u) || u.startsWith('data:')) return u;
    return 'https://img.alicdn.com/' + u.replace(/^\/+/, '');
  };

  U.imgTag = function (url, cls, extra) {
    return '<img src="' + U.esc(url) + '" class="' + (cls || '') + '" loading="lazy" decoding="async" ' +
      (extra || '') + ' onerror="this.onerror=null;this.classList.add(\'img-fail\')">';
  };

  /* 占位 SVG（商品/订单无图时） */
  U.PLACEHOLDER_IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="#b9c2d0" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>'
  );

  /* ---------- 本地缓存（会话级，带 TTL 与 SWR 支持） ---------- */
  const PREFIX = 'xgj:v1:';
  const Cache = {
    get: function (key) {
      try {
        const raw = sessionStorage.getItem(PREFIX + key);
        if (!raw) return null;
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== 'object') return null;
        return { data: obj.d, ts: obj.t || 0 };
      } catch (e) { return null; }
    },
    set: function (key, data, ts) {
      try {
        sessionStorage.setItem(PREFIX + key, JSON.stringify({ d: data, t: ts || Date.now() }));
      } catch (e) {
        /* 配额满：清理同前缀最旧的一半再试一次 */
        try {
          const keys = [];
          for (let i = 0; i < sessionStorage.length; i++) {
            const k = sessionStorage.key(i);
            if (k && k.indexOf(PREFIX) === 0) keys.push(k);
          }
          keys.sort();
          keys.slice(0, Math.ceil(keys.length / 2)).forEach(k => sessionStorage.removeItem(k));
          sessionStorage.setItem(PREFIX + key, JSON.stringify({ d: data, t: ts || Date.now() }));
        } catch (e2) { /* 忽略 */ }
      }
    },
    del: function (key) { try { sessionStorage.removeItem(PREFIX + key); } catch (e) {} },
    delPrefix: function (prefix) {
      try {
        const full = PREFIX + prefix;
        const kill = [];
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k && k.indexOf(full) === 0) kill.push(k);
        }
        kill.forEach(k => sessionStorage.removeItem(k));
      } catch (e) {}
    },
    clearAll: function () { Cache.delPrefix(''); }
  };
  U.Cache = Cache;

  /* ---------- 图标（线性 24x24，currentColor） ---------- */
  const ICONS = {
    box: 'M21 8l-9-5-9 5 9 5 9-5zm0 0v8l-9 5-9-5V8',
    box2: 'M3.5 7.5L12 3l8.5 4.5v9L12 21l-8.5-4.5v-9zM3.5 7.5L12 12l8.5-4.5M12 12v9',
    receipt: 'M5 3h14v18l-2.5-1.8L14 21l-2-1.8L10 21l-2.5-1.8L5 21V3zM8.5 8h7M8.5 12h7M8.5 16h4',
    refund: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5',
    ticket: 'M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v1.5a2.5 2.5 0 0 0 0 5V16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-1.5a2.5 2.5 0 0 0 0-5V8zM14 6v2M14 11v2M14 16v2',
    activity: 'M3 12h4l2.5-7 4 14 2.5-7h5',
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z',
    refresh: 'M20 11a8 8 0 0 0-14.6-4.2M4 4v4.5h4.5M4 13a8 8 0 0 0 14.6 4.2M20 20v-4.5h-4.5',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.6-3.6',
    star: 'M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1L3.2 9.4l6.1-.8L12 3z',
    eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    edit: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
    x: 'M6 6l12 12M18 6L6 18',
    plus: 'M12 5v14M5 12h14',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
    image: 'M3 5h18v14H3V5zM3 16l5-5 4 4 4-4 5 5M8.5 9.5a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4z',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    alert: 'M12 3l9.5 17h-19L12 3zM12 10v4.5M12 17.4v.2',
    info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5.5M12 7.6v.2',
    copy: 'M9 9h11v11H9V9zM5 15H4V4h11v1',
    chevL: 'M15 5l-7 7 7 7',
    chevR: 'M9 5l7 7-7 7',
    chevD: 'M5 9l7 7 7-7',
    chevU: 'M5 15l7-7 7 7',
    truck: 'M3 6h11v10H3V6zM14 9h4l3 3v4h-7V9zM7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
    clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2',
    user: 'M20 21a8 8 0 0 0-16 0M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
    filter: 'M3 5h18l-7 8v5.5l-4 2V13L3 5z',
    shop: 'M4 10v10h16V10M3 10l1.8-6h14.4L21 10a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z',
    bolt: 'M13 2L4 14h7l-1 8 9-12h-7l1-8z',
    layers: 'M12 3l9 5-9 5-9-5 9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
    tag: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 8a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8z',
    key: 'M14.5 9.5a4.5 4.5 0 1 1-8.7 1.5L3 13.5V17h3.5v-2H9v-2h1.5l1.5-1.5a4.5 4.5 0 0 1 2.5-2zm1.5-1.5h.01'
  };

  U.icon = function (name, cls) {
    const p = ICONS[name] || ICONS.info;
    return '<svg class="ico ' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + p + '"/></svg>';
  };

  X.U = U;
})(window.XGJ = window.XGJ || {});
