/* POST /api/upload
   请求体：图片原始二进制（Content-Type: image/jpeg | image/png | image/webp）
   请求头（可选）：X-Access-Token（若服务端设置了 ACCESS_TOKEN，需与系统设置一致）
   响应：{ code: 0, msg: 'OK', data: { id, url, key, size, type } }
   存储：Cloudflare KV（绑定名 IMG_KV，在 wrangler.toml 声明），键 img/<id>
   可选环境变量：IMG_PUBLIC_BASE —— 返回给前端的图片访问根地址（默认取当前请求的 origin） */
import { json, CORS_HEADERS, tokenOk } from '../_lib/core.js';

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4MB（前端会先压缩，通常 200KB~1MB）

/* 允许的图片类型与文件头（魔数）校验，防止把任意内容存成图片 */
const ALLOWED = {
  'image/jpeg': { ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
  'image/png': { ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  'image/webp': { ext: 'webp', magic: [0x52, 0x49, 0x46, 0x46] } // RIFF....WEBP
};

function publicBase(request, env) {
  const configured = String((env && env.IMG_PUBLIC_BASE) || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  try { return new URL(request.url).origin; } catch (e) { return ''; }
}

function randomId() {
  const bytes = new Uint8Array(8);
  try {
    crypto.getRandomValues(bytes);
  } catch (e) {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(36).padStart(2, '0');
  return 'p' + Date.now().toString(36) + s.slice(0, 10);
}

export async function onRequest(context) {
  const { request, env } = context;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (method !== 'POST') {
    return json({ code: 405, msg: '仅支持 POST（请求体为图片二进制，Content-Type: image/jpeg|png|webp）' }, 405);
  }
  if (!tokenOk(request, env)) {
    return json({ code: 401, msg: '访问口令不正确或未填写，请在系统设置里填写访问口令' }, 401);
  }

  const bucket = env && env.IMG_KV;
  if (!bucket || typeof bucket.put !== 'function') {
    return json({ code: 503, msg: '图片存储未绑定：请在 Pages 项目配置里绑定 KV 命名空间 IMG_KV 后重新部署（见 wrangler.toml 与 README）' }, 503);
  }

  const type = String(request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const cfg = ALLOWED[type];
  if (!cfg) {
    return json({ code: 415, msg: '仅支持 JPG / PNG / WebP 图片' }, 415);
  }

  const declared = parseInt(request.headers.get('Content-Length') || '0', 10);
  if (isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    return json({ code: 413, msg: '图片过大（上限 ' + Math.round(MAX_UPLOAD_BYTES / 1024 / 1024) + 'MB）' }, 413);
  }

  let buf;
  try {
    buf = await request.arrayBuffer();
  } catch (e) {
    return json({ code: 400, msg: '读取上传内容失败' }, 400);
  }
  const bytes = new Uint8Array(buf);
  if (bytes.length < 16) {
    return json({ code: 400, msg: '图片内容为空或已损坏' }, 400);
  }
  if (bytes.length > MAX_UPLOAD_BYTES) {
    return json({ code: 413, msg: '图片过大（上限 ' + Math.round(MAX_UPLOAD_BYTES / 1024 / 1024) + 'MB）' }, 413);
  }

  let ok = cfg.magic.every(function (b, i) { return bytes[i] === b; });
  if (ok && type === 'image/webp') {
    ok = bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50; // WEBP
  }
  if (!ok) {
    return json({ code: 415, msg: '文件内容不是有效的 ' + cfg.ext.toUpperCase() + ' 图片' }, 415);
  }

  const id = randomId();
  const key = 'img/' + id;
  const meta = { type: type, size: bytes.length, created: Date.now() };
  try {
    await bucket.put(key, buf, { metadata: meta });
  } catch (e) {
    return json({ code: 500, msg: '写入图片存储失败：' + ((e && e.message) || e) }, 500);
  }

  const base = publicBase(request, env);
  return json({
    code: 0,
    msg: 'OK',
    data: { id: id, key: key, url: base + '/api/img/' + id, size: bytes.length, type: type }
  }, 200, { 'Cache-Control': 'no-store' });
}
