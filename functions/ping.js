/* GET /ping —— 健康检查 / 测速。若服务端设置了 ACCESS_TOKEN，则需带 X-Access-Token 请求头 */
import { json, CORS_HEADERS, tokenOk } from './_lib/core.js';

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method.toUpperCase() === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (!tokenOk(request, env)) {
    return json({ code: 401, msg: '访问口令不正确或未填写，请在系统设置里填写访问口令' }, 401);
  }
  return new Response('ok', {
    status: 200,
    headers: Object.assign({}, CORS_HEADERS, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    })
  });
}
