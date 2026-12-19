/* 配置 + 接口请求层：并发排队、超时、只读请求失败重试、耗时日志 */
(function (X) {
  'use strict';

  const CFG_KEY = 'xgj:config:v1';

  const DEFAULTS = {
    /* 请求通道：worker = 经 Cloudflare Pages Functions / Worker 中转（推荐，密钥只存服务端环境变量）；
       direct = 浏览器直连闲管家源站（本地签名，需在设置里填 AppKey/AppSecret，仅本机自用） */
    channel: 'worker',
    /* 中转地址：留空 = 当前站点同源（Pages 部署默认走 /api/gw；也可指向独立 Worker，如 https://xxx.workers.dev） */
    workerUrl: '',
    /* 访问口令：对应服务端环境变量 ACCESS_TOKEN；服务端未设置时留空 */
    accessToken: '',
    directBase: 'https://open.goofish.pro',
    /* 直连模式账密：默认留空（前端不含任何密钥）；仅在本机自用时于「系统设置」里填写 */
    appKey: '',
    appSecret: '',
    storeName: '叶刘军',
    productPageSize: 10,   // 与后端写后清缓存的默认 body 保持一致
    orderPageSize: 20,
    kamiPageSize: 20,
    autoThumb: true,       // 商品列表自动懒加载缩略图
    forceOnRefresh: true,  // 手动刷新时带 X-Force-Refresh 绕过边缘缓存
    cacheTtlMin: 5         // 本地缓存保鲜时间（分钟）
  };

  /* 中转端点（Pages Function / Worker 统一协议） */
  const PROXY_PATH = '/api/gw';

  const Config = {
    data: Object.assign({}, DEFAULTS),
    load: function () {
      try {
        const raw = localStorage.getItem(CFG_KEY);
        if (raw) {
          const obj = JSON.parse(raw);
          if (obj && typeof obj === 'object') this.data = Object.assign({}, DEFAULTS, obj);
        }
      } catch (e) { /* 忽略损坏的配置 */ }
      return this.data;
    },
    get: function () { return this.data; },
    set: function (patch) {
      this.data = Object.assign({}, this.data, patch || {});
      try { localStorage.setItem(CFG_KEY, JSON.stringify(this.data)); } catch (e) {}
      return this.data;
    },
    reset: function () {
      this.data = Object.assign({}, DEFAULTS);
      try { localStorage.removeItem(CFG_KEY); } catch (e) {}
      return this.data;
    },
    defaults: DEFAULTS
  };

  function ApiError(message, extra) {
    const err = new Error(message);
    err.name = 'ApiError';
    Object.assign(err, extra || {});
    return err;
  }

  const MAX_CONCURRENT = 6;
  let active = 0;
  const waiters = [];

  function acquire() {
    if (active < MAX_CONCURRENT) { active++; return Promise.resolve(); }
    return new Promise(resolve => waiters.push(resolve));
  }
  function release() {
    const next = waiters.shift();
    if (next) next();           // 槽位直接转让，active 不变
    else active = Math.max(0, active - 1);
  }

  const logs = [];              // 最新的在前
  const listeners = new Set();
  const inflightReads = new Map();

  function emit(entry) {
    logs.unshift(entry);
    if (logs.length > 60) logs.length = 60;
    listeners.forEach(fn => { try { fn(entry); } catch (e) {} });
  }

  function now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  function bodyKey(path, body) {
    let s;
    try { s = JSON.stringify(body || {}); } catch (e) { s = String(body); }
    return path + '|' + s;
  }

  /* 直连模式：本地签名，构造闲管家源站请求（与 Worker 内算法一致） */
  function buildDirect(cfg, path, bodyString) {
    const base = String(cfg.directBase || 'https://open.goofish.pro').trim().replace(/\/+$/, '');
    const appKey = String(cfg.appKey || '').trim();
    const appSecret = String(cfg.appSecret || '').trim();
    if (!appKey || !appSecret) {
      throw ApiError('直连模式尚未填写 AppKey / AppSecret，请在右上角设置中补全', { kind: 'config', path: path });
    }
    if (!X.md5) {
      throw ApiError('缺少 MD5 脚本（assets/js/md5.js），无法在本地生成签名', { kind: 'config', path: path });
    }
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const bodyMd5 = X.md5(bodyString);
    const sign = X.md5(appKey + ',' + bodyMd5 + ',' + timestamp + ',' + appSecret);
    const url = base + path + '?appid=' + encodeURIComponent(appKey) + '&timestamp=' + timestamp + '&sign=' + sign;
    return {
      url: url,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyString,
        cache: 'no-store'
      }
    };
  }

  /* 单次请求：返回 { result, data, ms, bytes } */
  async function once(path, body, opts) {
    const cfg = Config.get();
    const timeout = opts.timeout || (opts.write ? 30000 : 20000);
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);

    const direct = cfg.channel === 'direct';
    let url, init;
    if (direct) {
      let built;
      try {
        built = buildDirect(cfg, path, JSON.stringify(body || {}));
      } catch (e) {
        clearTimeout(timer);
        throw e;
      }
      url = built.url;
      init = Object.assign({}, built.init, { signal: ctrl.signal });
    } else {
      /* 留空 = 同源（Pages 部署走 /api/gw）；填写则指向独立 Worker 根地址 */
      const base = String(cfg.workerUrl || '').trim().replace(/\/+$/, '');
      const headers = { 'Content-Type': 'application/json' };
      if (opts.force) headers['X-Force-Refresh'] = 'true';
      const token = String(cfg.accessToken || '').trim();
      if (token) headers['X-Access-Token'] = token;
      url = base + PROXY_PATH;
      init = {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ path: path, body: body || {} }),
        signal: ctrl.signal,
        cache: 'no-store'
      };
    }

    const started = now();
    let resp, text;
    try {
      await acquire();
      try {
        resp = await fetch(url, init);
        text = await resp.text();
      } finally {
        release();
      }
    } catch (e) {
      clearTimeout(timer);
      if (timedOut || (e && e.name === 'AbortError')) {
        throw ApiError('请求超时（' + Math.round(timeout / 1000) + ' 秒无响应）', { kind: 'timeout', path: path });
      }
      throw ApiError('网络请求失败，连接可能被重置' + (direct ? '或闲管家源站无法访问' : '或中转服务无法访问'), { kind: 'network', path: path, cause: e });
    }
    clearTimeout(timer);

    const ms = now() - started;
    let result;
    try {
      result = JSON.parse(text);
    } catch (e) {
      throw ApiError('接口返回了非 JSON 内容（HTTP ' + resp.status + '），' + (direct ? '源站异常或地址不正确' : '中转服务异常（请确认已部署 functions 且地址正确）'), { kind: 'json', path: path, status: resp.status, ms: ms, bytes: text.length });
    }
    if (!result || typeof result !== 'object') {
      throw ApiError('接口返回格式异常', { kind: 'json', path: path, ms: ms, bytes: text.length });
    }
    if (result.code !== 0) {
      throw ApiError(result.msg || result.message || ('接口返回失败（code ' + result.code + '）'), {
        kind: 'api', path: path, code: result.code, ms: ms, bytes: text.length, status: resp.status
      });
    }
    return {
      result: result, data: result.data, ms: ms, bytes: text.length, status: resp.status,
      proxyCache: resp.headers.get('X-Proxy-Cache') || '',
      proxyAge: resp.headers.get('X-Proxy-Age') || ''
    };
  }

  async function request(path, body, opts) {
    opts = opts || {};
    const key = bodyKey(path, body);
    if (!opts.write && !opts.force && !opts.noDedupe && inflightReads.has(key)) {
      return inflightReads.get(key);
    }

    const task = (async function () {
      const attempts = opts.write ? 1 : (opts.retry === false ? 1 : 2);
      let lastErr = null;
      for (let i = 0; i < attempts; i++) {
        const t0 = now();
        try {
          const r = await once(path, body, opts);
          emit({ at: Date.now(), path: path, ms: r.ms, bytes: r.bytes, ok: true, status: r.status, forced: !!opts.force, write: !!opts.write, error: '', cache: r.proxyCache || '', age: r.proxyAge || '' });
          return r;
        } catch (e) {
          lastErr = e;
          const retriable = i < attempts - 1 && e && e.kind === 'network';
          if (!retriable) {
            emit({
              at: Date.now(), path: path, ms: (e && e.ms) || (now() - t0), bytes: (e && e.bytes) || 0,
              ok: false, status: (e && e.status) || 0, forced: !!opts.force, write: !!opts.write,
              error: (e && e.message) || '未知错误'
            });
            throw e;
          }
          await new Promise(r => setTimeout(r, 300));
        }
      }
      throw lastErr;
    })();

    if (!opts.write && !opts.force && !opts.noDedupe) {
      inflightReads.set(key, task);
      task.then(() => inflightReads.delete(key), () => inflightReads.delete(key));
    }
    return task;
  }

  const Api = {
    /* 只读接口：返回 data，业务失败抛错 */
    read: function (path, body, opts) {
      opts = Object.assign({ write: false }, opts || {});
      return request(path, body, opts).then(r => r.data);
    },
    /* 写接口：不重试、不去重 */
    write: function (path, body, opts) {
      opts = Object.assign({ write: true }, opts || {});
      return request(path, body, opts).then(r => r.data);
    },
    /* 原始调用（返回完整响应，调试用） */
    raw: function (path, body, opts) {
      opts = opts || {};
      return request(path, body, opts);
    },
    /* 连通性测试：Worker 通道测 GET /ping；直连通道测一次最轻的签名商品接口（page_size=1） */
    ping: async function (opts) {
      opts = opts || {};
      const cfg = Config.get();
      if (cfg.channel === 'direct') {
        const timeout = opts.timeout || 10000;
        const ctrl = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
        const started = now();
        try {
          let built;
          try {
            built = buildDirect(cfg, '/api/open/product/list', JSON.stringify({ page: 1, page_size: 1 }));
          } catch (e) { clearTimeout(timer); throw e; }
          const resp = await fetch(built.url, Object.assign({}, built.init, { signal: ctrl.signal }));
          const text = await resp.text();
          clearTimeout(timer);
          const ms = now() - started;
          let j = null;
          try { j = JSON.parse(text); } catch (e) {}
          if (!j || typeof j !== 'object') {
            throw ApiError('直连返回了非 JSON 内容（HTTP ' + resp.status + '）', { kind: 'json', status: resp.status, ms: ms });
          }
          if (j.code !== 0) {
            throw ApiError(j.msg || ('接口返回失败（code ' + j.code + '）'), { kind: 'api', code: j.code, status: resp.status, ms: ms });
          }
          emit({ at: Date.now(), path: '/ping·直连', ms: ms, bytes: text.length, ok: true, status: resp.status, forced: false, write: false, error: '' });
          return ms;
        } catch (e) {
          clearTimeout(timer);
          const ms = now() - started;
          const err = (e && e.name === 'ApiError') ? e : (timedOut
            ? ApiError('直连测试超时（' + Math.round(timeout / 1000) + ' 秒）', { kind: 'timeout', path: '/ping·直连' })
            : ApiError('无法连接闲管家源站（网络错误）', { kind: 'network', path: '/ping·直连' }));
          emit({ at: Date.now(), path: '/ping·直连', ms: ms, bytes: 0, ok: false, status: (err && err.status) || 0, forced: false, write: false, error: err.message });
          throw err;
        }
      }
      const base = String(cfg.workerUrl || '').trim().replace(/\/+$/, '');
      const timeout = opts.timeout || 10000;
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
      const started = now();
      try {
        const headers = {};
        const token = String(cfg.accessToken || '').trim();
        if (token) headers['X-Access-Token'] = token;
        const resp = await fetch(base + '/ping?t=' + Date.now(), { method: 'GET', cache: 'no-store', signal: ctrl.signal, headers: headers });
        const pingText = await resp.text();
        clearTimeout(timer);
        const ms = now() - started;
        if (!resp.ok) {
          let pmsg = '';
          try { pmsg = JSON.parse(pingText).msg || ''; } catch (e) {}
          throw ApiError(pmsg || ('中转服务返回 HTTP ' + resp.status), { kind: 'http', status: resp.status, ms: ms });
        }
        emit({ at: Date.now(), path: '/ping', ms: ms, bytes: pingText.length, ok: true, status: resp.status, forced: true, write: false, error: '' });
        return ms;
      } catch (e) {
        clearTimeout(timer);
        const ms = now() - started;
        const err = (e && e.name === 'ApiError') ? e : (timedOut
          ? ApiError('连通性测试超时（' + Math.round(timeout / 1000) + ' 秒）', { kind: 'timeout', path: '/ping' })
          : ApiError('无法连接中转服务（网络错误）', { kind: 'network', path: '/ping' }));
        emit({ at: Date.now(), path: '/ping', ms: ms, bytes: 0, ok: false, status: (err && err.status) || 0, forced: true, write: false, error: err.message });
        throw err;
      }
    },
    /* 设置弹窗里的「测试连接」：用表单里尚未保存的参数试一次直连签名请求 */
    testDirect: async function (over) {
      const cfg = Object.assign({}, Config.get(), over || {});
      cfg.channel = 'direct';
      const timeout = 12000;
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
      const started = now();
      try {
        const built = buildDirect(cfg, '/api/open/product/list', JSON.stringify({ page: 1, page_size: 1 }));
        const resp = await fetch(built.url, Object.assign({}, built.init, { signal: ctrl.signal }));
        const text = await resp.text();
        clearTimeout(timer);
        const ms = now() - started;
        let j = null;
        try { j = JSON.parse(text); } catch (e) {}
        if (!j || typeof j !== 'object') throw ApiError('源站返回了非 JSON 内容（HTTP ' + resp.status + '）', { kind: 'json', status: resp.status, ms: ms });
        if (j.code !== 0) throw ApiError(j.msg || ('接口返回失败（code ' + j.code + '）'), { kind: 'api', code: j.code, ms: ms });
        return ms;
      } catch (e) {
        clearTimeout(timer);
        if (e && e.name === 'ApiError') throw e;
        if (e && e.kind) throw e;
        throw ApiError(timedOut ? '测试超时（' + Math.round(timeout / 1000) + ' 秒无响应）' : '连接失败：无法访问该地址（网络错误）', { kind: timedOut ? 'timeout' : 'network' });
      }
    },
    logs: logs,
    subscribe: function (fn) { listeners.add(fn); return () => listeners.delete(fn); },
    latest: function () { return logs[0] || null; },
    clearLogs: function () { logs.length = 0; listeners.forEach(fn => { try { fn(null); } catch (e) {} }); },
    bodyKey: bodyKey
  };

  /* 统一错误提示文案 */
  Api.message = function (err) {
    if (!err) return '操作失败';
    return err.message || String(err);
  };

  Config.load();
  X.Config = Config;
  X.ApiError = ApiError;
  X.Api = Api;
})(window.XGJ = window.XGJ || {});
