/* GET|HEAD /api/img/<id>
   读取 /api/upload 存入 Cloudflare KV（IMG_KV）的图片，公开只读（id 为随机不可枚举）
   响应头带一年强缓存 + ETag；支持 If-None-Match 304 */
import { json, CORS_HEADERS } from '../../_lib/core.js';

const ID_RE = /^[a-z0-9]{10,40}$/;

function notFound(headOnly) {
  if (headOnly) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return json({ code: 404, msg: '图片不存在或已失效' }, 404, { 'Cache-Control': 'no-store' });
}

async function handle(context, headOnly) {
  const { request, env, params } = context;
  const id = String((params && params.id) || '').trim().toLowerCase();
  if (!ID_RE.test(id)) return notFound(headOnly);

  const bucket = env && env.IMG_KV;
  if (!bucket || typeof bucket.getWithMetadata !== 'function') {
    return json({ code: 503, msg: '图片存储未绑定（缺少 IMG_KV）' }, 503, { 'Cache-Control': 'no-store' });
  }

  let res;
  try {
    res = await bucket.getWithMetadata('img/' + id, 'arrayBuffer');
  } catch (e) {
    return json({ code: 500, msg: '读取图片失败' }, 500, { 'Cache-Control': 'no-store' });
  }
  const value = res && res.value;
  if (!value || typeof value.byteLength !== 'number' || !value.byteLength) return notFound(headOnly);

  const meta = (res && res.metadata) || {};
  const type = String(meta.type || 'image/jpeg');
  const etag = '"' + id + '"';
  const headers = Object.assign({}, CORS_HEADERS, {
    'Content-Type': type,
    'Content-Length': String(value.byteLength),
    'Cache-Control': 'public, max-age=31536000, immutable',
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'none'
  });
  if (request.headers.get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers: headers });
  }
  return new Response(headOnly ? null : value, { status: 200, headers: headers });
}

export async function onRequestGet(context) {
  return handle(context, false);
}

export async function onRequestHead(context) {
  return handle(context, true);
}
