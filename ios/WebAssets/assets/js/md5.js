/* 轻量 MD5（UTF-8 输入，小写 hex 输出）——用于「浏览器直连」模式下按闲管家规则本地签名 */
(function (root) {
  'use strict';
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];

  function toBytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str));
    const s = unescape(encodeURIComponent(String(str)));
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
  }

  function md5(str) {
    const bytes = toBytes(str);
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
        const sum = (A + F + K[i] + M[g]) | 0;
        const rot = ((sum << S[i]) | (sum >>> (32 - S[i]))) >>> 0;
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

  root.XGJ = root.XGJ || {};
  root.XGJ.md5 = md5;
  if (typeof module !== 'undefined' && module.exports) module.exports = md5;
})(typeof window !== 'undefined' ? window : globalThis);
