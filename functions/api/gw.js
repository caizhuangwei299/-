/* POST /api/gw
   请求体：{ path: "/api/open/...", body: { ... } }
   请求头（可选）：X-Force-Refresh: true（绕过边缘缓存）；X-Access-Token（若服务端设置了 ACCESS_TOKEN）
   响应：闲管家原始 JSON（code === 0 为成功） */
import { handleApiCall, json, CORS_HEADERS, tokenOk, validatePath } from '../_lib/core.js';

const MAX_BODY_BYTES = 1024 * 1024;

export async function onRequest(context) {
  const { request, env } = context;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (method !== 'POST') {
    return json({ code: 405, msg: '仅支持 POST（请求体 { path, body }）' }, 405);
  }
  if (!tokenOk(request, env)) {
    return json({ code: 401, msg: '访问口令不正确或未填写，请在系统设置里填写访问口令' }, 401);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (e) {
    return json({ code: 400, msg: '请求体不是合法 JSON（需要 { path, body }）' }, 400);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return json({ code: 400, msg: '请求体格式应为 { path, body }' }, 400);
  }

  const path = validatePath(payload.path);
  if (!path) {
    return json({ code: 400, msg: '接口路径不合法（仅允许 /api/open/ 下的接口）' }, 400);
  }

  let body = payload.body;
  if (body === undefined || body === null) body = {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    return json({ code: 400, msg: 'body 需为 JSON 对象' }, 400);
  }
  let bodyLen = 0;
  try { bodyLen = JSON.stringify(body).length; } catch (e) { return json({ code: 400, msg: 'body 无法序列化' }, 400); }
  if (bodyLen > MAX_BODY_BYTES) {
    return json({ code: 413, msg: '请求体过大（上限 1MB）' }, 413);
  }

  const forceRefresh = request.headers.get('X-Force-Refresh') === 'true';
  const bg = {
    waitUntil: function (p) {
      try { if (typeof context.waitUntil === 'function') context.waitUntil(p); } catch (e) {}
    }
  };

  try {
    return await handleApiCall(path, body, env, bg, forceRefresh || false);
  } catch (e) {
    return json({ code: 500, msg: '代理执行出错：' + ((e && e.message) || e) }, 500);
  }
}
