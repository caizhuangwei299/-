/* =========================================================
   后端公共库（Cloudflare Pages Functions）
   - MD5 + 稳定序列化：按闲管家开放平台规则本地加签
   - 只读接口边缘缓存（Cache API）+ 写操作后清缓存
   - 访问口令校验（可选，env.ACCESS_TOKEN）
   ========================================================= */

/* 允许缓存的只读接口（写操作会按分组自增「缓存代」使其失效，见 WRITE_AFFECTS） */
const READ_ONLY_PATHS = [
  '/api/open/product/list',
  '/api/open/product/detail',
  '/api/open/order/list',
  '/api/open/order/detail',
  '/api/open/order/kam/list',
  '/api/open/express/companies',
  '/api/open/trade/refund/list',
  '/api/open/trade/refund/detail',
  '/api/open/trade/refund/refused/reason',
  '/api/open/kami/kind/list',
  '/api/open/kami/kind/info',
  '/api/open/kami/category/list',
  '/api/open/product/category/list',
  '/api/open/product/pv/list',
  '/api/open/user/authorize/list',
  '/api/open/user/address/list'
];

/* 写操作路径：成功后清除相关缓存，且响应不缓存 */
const WRITE_PATHS = [
  '/api/open/product/create',
  '/api/open/product/edit',
  '/api/open/product/edit/stock',
  '/api/open/product/publish',
  '/api/open/product/downShelf',
  '/api/open/product/delete',
  '/api/open/order/ship',
  '/api/open/trade/logistics/dummy/send',
  '/api/open/trade/logistics/waybill/modify',
  '/api/open/trade/refund/operate/agree',
  '/api/open/trade/refund/operate/refused',
  '/api/open/kami/storage/create',
  '/api/open/kami/kind/create',
  '/api/open/kami/kind/edit',
  '/api/open/kami/kind/delete',
  '/api/open/kami/category/create',
  '/api/open/kami/category/edit',
  '/api/open/kami/category/delete'
];

/* 路径分组：/api/open/<product|order|trade|kami>/... → 缓存分组 */
const GROUP_BY_SEGMENT = { product: 'product', order: 'order', trade: 'refund', kami: 'kami' };
/* 某分组发生写操作后，需要失效哪些分组的缓存（退款会改变订单状态，故同时失效 order） */
const WRITE_AFFECTS = {
  product: ['product'],
  refund: ['refund', 'order'],
  kami: ['kami'],
  order: ['order']
};

const DEFAULT_TTL_SECONDS = 300;
const MAX_BODY_BYTES = 1024 * 1024;      // 1MB，足够卡密批量入库
const UPSTREAM_TIMEOUT_MS = 25000;

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Force-Refresh, X-Access-Token',
  'Access-Control-Expose-Headers': 'X-Proxy-Cache, X-Proxy-Age',
  'Access-Control-Max-Age': '86400'
};

/* 统一 JSON 响应（始终带 CORS 头） */
export function json(data, status, extra) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, CORS_HEADERS, extra || {})
  });
}

/* 可选访问口令：env.ACCESS_TOKEN 为空则放行；否则要求请求头 X-Access-Token 一致 */
export function tokenOk(request, env) {
  const expected = String((env && env.ACCESS_TOKEN) || '').trim();
  if (!expected) return true;
  const got = String(request.headers.get('X-Access-Token') || '').trim();
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/* 只允许 /api/open/ 下的普通路径，防止被当成任意 URL 代理 */
export function validatePath(raw) {
  if (typeof raw !== 'string') return null;
  const path = raw.trim();
  if (!path || path.length > 160) return null;
  if (!/^\/api\/open\/[A-Za-z0-9_\/-]+$/.test(path)) return null;
  if (path.indexOf('//') !== -1 || path.indexOf('..') !== -1 || path.indexOf('/./') !== -1) return null;
  return path;
}

/* ---------- MD5（UTF-8 输入，小写 hex 输出） ---------- */
const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];

export function md5(str) {
  const bytes = new TextEncoder().encode(String(str));
  const len = bytes.length;
  const total = (((len + 8) >> 6) << 6) + 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[len] = 0x80;
  const bitLen = len * 8;
  const lo = bitLen >>> 0;
  const hi = Math.floor(bitLen / 4294967296) >>> 0;
  buf[total - 8] = lo & 0xff;
  buf[total - 7] = (lo >>> 8) & 0xff;
  buf[total - 6] = (lo >>> 16) & 0xff;
  buf[total - 5] = (lo >>> 24) & 0xff;
  buf[total - 4] = hi & 0xff;
  buf[total - 3] = (hi >>> 8) & 0xff;
  buf[total - 2] = (hi >>> 16) & 0xff;
  buf[total - 1] = (hi >>> 24) & 0xff;

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      M[i] = (buf[j] | (buf[j + 1] << 8) | (buf[j + 2] << 16) | (buf[j + 3] << 24)) >>> 0;
    }
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
      else { F = C ^ (B | ~D); g = (7 * i) & 15; }
      const sum = (A + F + MD5_K[i] + M[g]) | 0;
      const rot = ((sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]))) >>> 0;
      const nb = (B + rot) >>> 0;
      A = D; D = C; C = B; B = nb;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  let out = '';
  [a0, b0, c0, d0].forEach(function (n) {
    for (let k = 0; k < 4; k++) out += ((n >>> (k * 8)) & 0xff).toString(16).padStart(2, '0');
  });
  return out;
}

/* 稳定序列化：递归排序对象键（跳过 undefined，与 JSON.stringify 行为一致），相同请求体生成相同字符串与 MD5 */
export function stableStringify(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(stableStringify).join(',') + ']';
  const keys = Object.keys(obj).filter(function (k) { return obj[k] !== undefined; }).sort();
  return '{' + keys.map(function (k) { return JSON.stringify(k) + ':' + stableStringify(obj[k]); }).join(',') + '}';
}

/* 与闲管家一致的签名：sign = md5(appKey + "," + md5(bodyString) + "," + timestamp + "," + appSecret) */
export function buildSignedRequest(env, path, bodyString) {
  const appKey = String(env.APP_KEY || '').trim();
  const appSecret = String(env.APP_SECRET || '').trim();
  const base = String(env.API_BASE || 'https://open.goofish.pro').trim().replace(/\/+$/, '');
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const bodyMd5 = md5(bodyString);
  const sign = md5(appKey + ',' + bodyMd5 + ',' + timestamp + ',' + appSecret);
  return {
    url: base + path + '?appid=' + encodeURIComponent(appKey) + '&timestamp=' + timestamp + '&sign=' + sign,
    bodyMd5: bodyMd5
  };
}

export function cacheTtl(env) {
  const n = parseInt(String((env && env.CACHE_TTL_SECONDS) || ''), 10);
  return (isFinite(n) && n >= 0) ? n : DEFAULT_TTL_SECONDS;
}

function groupOf(path) {
  const m = /^\/api\/open\/([A-Za-z0-9_]+)\//.exec(path);
  return (m && GROUP_BY_SEGMENT[m[1]]) || 'other';
}

function genKeyOf(group) {
  return new Request('https://cache.internal/__gen/' + group, { method: 'GET' });
}

/* 读取某分组当前的「缓存代」（没有则视为 0） */
async function readGen(cache, group) {
  try {
    const r = await cache.match(genKeyOf(group));
    if (!r) return '0';
    const t = await r.text();
    return t || '0';
  } catch (e) { return '0'; }
}

/* 写操作成功后自增分组「缓存代」：旧代的数据键立即不再命中，全部相关分页/筛选/详情缓存一起失效 */
async function bumpGen(cache, group) {
  const next = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  await cache.put(genKeyOf(group), new Response(next, {
    headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'public, max-age=86400' }
  }));
}

function dataKeyOf(path, bodyMd5, gen) {
  return new Request('https://cache.internal' + path + '?bodyMd5=' + bodyMd5 + '&g=' + encodeURIComponent(gen), { method: 'GET' });
}

function runInBackground(ctx, promise) {
  try {
    const p = Promise.resolve(promise).catch(function () {});
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
    return p;
  } catch (e) { return Promise.resolve(); }
}

/* 代理调用闲管家：缓存、签名、超时、写后清缓存 */
export async function handleApiCall(path, rawBody, env, ctx, forceRefresh) {
  const appKey = String((env && env.APP_KEY) || '').trim();
  const appSecret = String((env && env.APP_SECRET) || '').trim();
  if (!appKey || !appSecret) {
    return json({ code: 500, msg: '服务端未配置 APP_KEY / APP_SECRET 环境变量，请在 Cloudflare Pages 项目设置里添加后重新部署' }, 500);
  }

  const body = (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)) ? rawBody : {};
  const bodyString = stableStringify(body);
  const isReadOnly = READ_ONLY_PATHS.some(function (p) { return path.indexOf(p) === 0; });
  const isWritePath = WRITE_PATHS.some(function (p) { return path.indexOf(p) === 0; });
  const ttl = cacheTtl(env);
  const hasCache = typeof caches !== 'undefined' && caches && caches.default;
  const cache = hasCache ? caches.default : null;
  const { url, bodyMd5 } = buildSignedRequest(env, path, bodyString);
  const group = groupOf(path);
  let cacheKey = null;

  /* 1) 只读接口先查边缘缓存（TTL 内直接返回；X-Force-Refresh 可绕过） */
  if (cache && isReadOnly && !forceRefresh && ttl > 0) {
    const gen = await readGen(cache, group);
    cacheKey = dataKeyOf(path, bodyMd5, gen);
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const text = await hit.text();
        const storedAt = Number(hit.headers.get('X-Stored-At') || 0);
        const age = storedAt ? Math.max(0, Math.round((Date.now() - storedAt) / 1000)) : 0;
        return new Response(text, {
          status: 200,
          headers: Object.assign({}, CORS_HEADERS, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Proxy-Cache': 'HIT',
            'X-Proxy-Age': String(age)
          })
        });
      }
    } catch (e) { /* 缓存读取失败时直接回源 */ }
  }

  /* 2) 回源闲管家（带 25 秒超时） */
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, UPSTREAM_TIMEOUT_MS);
  let upstream, respText;
  try {
    upstream = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyString,
      signal: ctrl.signal
    });
    respText = await upstream.text();
  } catch (e) {
    clearTimeout(timer);
    const aborted = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
    return json({
      code: aborted ? 504 : 502,
      msg: aborted ? '请求闲管家超时（' + Math.round(UPSTREAM_TIMEOUT_MS / 1000) + ' 秒无响应）' : '无法连接闲管家接口：' + ((e && e.message) || '网络错误')
    }, aborted ? 504 : 502);
  }
  clearTimeout(timer);

  let result;
  try {
    result = JSON.parse(respText);
  } catch (e) {
    return json({ code: 502, msg: '闲管家接口返回了非 JSON 内容（HTTP ' + upstream.status + '）' }, 502);
  }
  if (!result || typeof result !== 'object') {
    return json({ code: 502, msg: '闲管家接口返回格式异常' }, 502);
  }

  /* 3) 只读成功结果写入边缘缓存：有 waitUntil 时后台写入，不阻塞本次响应 */
  if (cache && isReadOnly && result.code === 0 && ttl > 0) {
    try {
      if (!cacheKey) {
        const gen = await readGen(cache, group);
        cacheKey = dataKeyOf(path, bodyMd5, gen);
      }
      const toStore = new Response(respText, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=' + ttl,
          'X-Stored-At': String(Date.now())
        }
      });
      if (ctx && typeof ctx.waitUntil === 'function') runInBackground(ctx, cache.put(cacheKey, toStore));
      else await cache.put(cacheKey, toStore);
    } catch (e) { /* 缓存写入失败不影响本次响应 */ }
  }

  /* 4) 写操作成功：自增受影响分组的「缓存代」，该分组所有分页/筛选/详情缓存立即失效 */
  if (cache && isWritePath && result.code === 0) {
    const groups = WRITE_AFFECTS[group] || [group];
    await Promise.all(groups.map(function (g) { return bumpGen(cache, g).catch(function () {}); }));
  }

  let cacheHeader = 'BYPASS';
  if (isReadOnly) cacheHeader = forceRefresh ? 'REFRESH' : (cache ? 'MISS' : 'OFF');

  const headers = Object.assign({}, CORS_HEADERS, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Proxy-Cache': cacheHeader
  });
  if (isReadOnly && result.code === 0) headers['Cache-Control'] = 'no-store';
  if (isWritePath) headers['Cache-Control'] = 'no-store, no-cache, must-revalidate';
  return new Response(JSON.stringify(result), { status: 200, headers: headers });
}
