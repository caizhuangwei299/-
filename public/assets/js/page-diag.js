/* 网络诊断：一键测速（ping + 各业务接口）、自动判定瓶颈、实时请求日志、旧版卡顿原因 */
(function (X) {
  'use strict';
  const U = X.U, UI = X.UI, Api = X.Api, Config = X.Config;
  const Toast = X.Toast;

  const TESTS = [
    { name: '商品列表', path: '/api/open/product/list', body: { page: 1, page_size: 10 } },
    { name: '订单列表', path: '/api/open/order/list', body: { page_no: 1, page_size: 20 } },
    { name: '售后列表', path: '/api/open/trade/refund/list', body: { page_no: 1, page_size: 20 } },
    { name: '卡密卡种列表', path: '/api/open/kami/kind/list', body: { page_no: 1, page_size: 20 } },
    { name: '卡密分类列表', path: '/api/open/kami/category/list', body: {} }
  ];

  const state = {
    root: null,
    mounted: false,
    running: false,
    unsub: null,
    logTimer: null,
    ping: [],
    results: [],
    force: false
  };

  function isDirect() { return Config.get().channel === 'direct'; }

  function shellHtml() {
    const direct = isDirect();
    const sub = direct
      ? '当前通道：浏览器直连闲管家源站（本地签名）。会先测 3 次最轻的签名请求（商品列表 page_size=1），再测商品、订单、售后、卡密各接口的真实响应耗时。直连没有中转服务，也不存在边缘缓存，测到的就是源站真实速度。'
      : '当前通道：Cloudflare Pages Functions / Worker 中转。依次测量「本机 → 中转服务」的连通耗时（/ping），以及商品、订单、售后、卡密各接口的真实响应耗时。如果只返回 ok 的 /ping 都很慢，说明瓶颈在网络线路而不是网页；如果 /ping 很快、业务接口很慢，说明慢在中转服务回源闲管家接口或边缘缓存未命中。';
    return '' +
      '<div class="diag-hero">' +
        '<div>' +
          '<h2>网络与接口测速</h2>' +
          '<p>' + sub + '</p>' +
        '</div>' +
        '<div class="diag-hero-actions">' +
          (direct ? '' : '<label class="check" title="勾选后请求带 X-Force-Refresh，跳过中转边缘缓存直接回源，用于测源站真实速度"><input type="checkbox" id="dForce"><span>强制回源测速</span></label>') +
          '<button type="button" class="btn btn-primary btn-lg" data-act="run">' + U.icon('bolt') + '开始测速</button>' +
        '</div>' +
      '</div>' +

      '<div class="kpi-grid" id="dKpi">' +
        kpiHtml(direct ? '连通性（直连）中位数' : '连通性 /ping 中位数', '—', '', '尚未测试', '') +
        kpiHtml('业务接口平均耗时', '—', '', '尚未测试', '') +
        kpiHtml('最慢接口', '—', '', '尚未测试', '') +
        kpiHtml('综合判定', '待测', '', '点击「开始测速」获取实时数据', '') +
      '</div>' +

      '<div class="verdict" id="dVerdict">' + U.icon('info') + '<div>点击右上角「开始测速」，会依次请求 1 次连通性接口和 5 个只读业务接口（不会修改任何数据）。测速完成后这里会给出瓶颈判断。</div></div>' +

      '<div class="card diag-card" style="margin-top:14px">' +
        '<div class="diag-card-head"><h3>' + U.icon('activity') + '各接口响应耗时</h3><span class="sub" id="dTime">未测试</span></div>' +
        '<div class="diag-card-body" id="dRows"><div class="muted" style="font-size:12.5px;padding:6px 0 4px">测速结果会显示在这里：绿色 &lt;800ms 流畅，黄色 800–2000ms 偏慢，红色 &gt;2000ms 很慢。</div></div>' +
        '<div class="diag-card-body diag-cache-hint">耗时 = 本机 → CF 边缘（参考 /ping）+ 边缘处理；标签「回源」表示还要加上 CF 边缘 → 闲管家源站的一整趟往返（常见几百毫秒到 1 秒多），「缓存命中」直接取边缘缓存不访问源站，所以接近 /ping 的耗时。新建或默认部署后第一次请求都是回源，再点一次「开始测速」即可看到缓存命中效果。</div>' +
      '</div>' +

      '<div class="card diag-card">' +
        '<div class="diag-card-head"><h3>' + U.icon('clock') + '最近请求日志 <span class="sub" id="dLogCount"></span></h3><button type="button" class="btn btn-ghost btn-sm" data-act="clear-log">清空日志</button></div>' +
        '<div class="diag-card-body"><div class="log-wrap" id="dLog"></div></div>' +
      '</div>' +

      '<div class="card diag-card">' +
        '<div class="diag-card-head"><h3>' + U.icon('info') + '旧版页面为什么卡：代码审查结论</h3></div>' +
        '<div class="diag-card-body">' +
          '<div class="cause-list">' +
            cause(1, '<b>打开商品页就自动预取整页详情</b>：列表接口本身不返回图片，旧版每次加载都会对当页最多 10 个商品逐个请求 <code>product/detail</code>（并发 3）；每返回一条就整行重绘一次，缩略图重新加载、卡片高度跳动，首屏要等 10 个慢请求陆续返回才"看起来完整"。') +
            cause(2, '<b>每个列表卡片都用了毛玻璃</b>：每行 <code>backdrop-filter: blur(30–40px)</code> + 全屏多层径向渐变模糊背景动画，低端手机/内置浏览器 GPU 合成压力大，滚动和点击都会掉帧。') +
            cause(3, '<b>四个独立 HTML 页面</b>：商品、订单、售后、卡密各自整页跳转、重新拉数据、重新注册点击拦截；导航还有 1.5–2 秒的 <code>nav-locked</code> 冷却，表现为"点了没反应"。') +
            cause(4, '<b>所有提示/确认都用 alert / confirm</b>：阻塞主线程，弹窗期间页面完全冻结，连续操作体验很差。') +
            cause(5, '<b>售后页每次都强制回源</b>：<code>X-Force-Refresh</code> 让 Worker 跳过缓存直接请求闲管家源站，旧版售后页每次加载/翻页/看详情都带着它；商品页手动刷新也强制回源。实测源站单次 1.7–5 秒，强制刷新自然慢。') +
            cause(6, '<b>请求失败没有兜底</b>：实测偶发连接被重置（HTTP 000），旧版对只读请求不做重试，失败就只剩一行报错；且旧的卡密页把接口返回的"元"当成"分"再除 100，成本显示和提交都会差 100 倍（新版已修正）。') +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function cause(n, html) {
    return '<div class="cause-item"><span class="cause-num">' + n + '</span><div>' + html + '</div></div>';
  }

  function kpiHtml(label, value, tone, sub, id) {
    return '<div class="kpi"><div class="kpi-label">' + U.esc(label) + '</div>' +
      '<div class="kpi-value ' + (tone || '') + '"' + (id ? ' id="' + id + '"' : '') + '>' + U.esc(value) + '</div>' +
      '<div class="kpi-sub">' + U.esc(sub) + '</div></div>';
  }

  function cacheTagHtml(r) {
    if (!r || !r.cache) return '';
    const map = { HIT: '命中', MISS: '回源', REFRESH: '强刷', BYPASS: '写入', OFF: '无缓存' };
    let label = map[r.cache] || r.cache;
    if (r.cache === 'HIT' && r.age !== '' && r.age !== undefined && r.age !== null) label += ' ' + r.age + 's';
    return '<span class="d-cache d-cache-' + U.esc(String(r.cache).toLowerCase()) + '">' + U.esc(label) + '</span>';
  }

  function toneOf(ms, ok) {
    if (!ok) return 'fail';
    if (ms < 800) return 'green';
    if (ms < 2000) return 'amber';
    return 'red';
  }
  function chipOf(ms, ok) {
    if (!ok) return UI.badge('失败', 'red');
    if (ms < 800) return UI.badge('流畅', 'green');
    if (ms < 2000) return UI.badge('偏慢', 'amber');
    return UI.badge('很慢', 'red');
  }

  function updateKpis(pingMs, results) {
    const root = state.root;
    if (!root) return;
    const kpis = U.$$('#dKpi .kpi', root);
    const ks = U.$$('#dKpi .kpi-sub', root);
    const kv = U.$$('#dKpi .kpi-value', root);
    if (kpis.length < 4) return;
    const set = function (i, value, tone, sub) {
      kv[i].textContent = value;
      kv[i].className = 'kpi-value ' + (tone || '');
      ks[i].textContent = sub;
    };

    // 1) 连通性测试
    const okPings = pingMs.filter(v => typeof v === 'number' && isFinite(v));
    if (!okPings.length) set(0, '不可达', 'red', isDirect() ? '3 次直连测试全部失败' : '3 次 /ping 全部失败');
    else {
      const sorted = okPings.slice().sort((a, b) => a - b);
      const med = sorted[Math.floor(sorted.length / 2)];
      set(0, U.ms(med), med < 500 ? 'green' : (med < 1000 ? 'amber' : 'red'),
        '最快 ' + U.ms(sorted[0]) + ' · 最慢 ' + U.ms(sorted[sorted.length - 1]));
    }

    // 2) 业务平均
    const okData = results.filter(r => r.ok);
    const failData = results.filter(r => !r.ok);
    const avg = okData.length ? okData.reduce((s, r) => s + r.ms, 0) / okData.length : 0;
    if (!okData.length) set(1, '全部失败', 'red', failData.length ? '共 ' + failData.length + ' 个接口全部请求失败' : '—');
    else set(1, U.ms(avg), avg < 800 ? 'green' : (avg < 2000 ? 'amber' : 'red'),
      '成功 ' + okData.length + ' / ' + results.length + ' 个接口' + (failData.length ? '，失败 ' + failData.length + ' 个' : ''));

    // 3) 最慢
    let slowest = null;
    results.forEach(r => { if (r.ok && (!slowest || r.ms > slowest.ms)) slowest = r; });
    if (slowest) set(2, U.ms(slowest.ms), 'amber', slowest.name);
    else set(2, '—', '', '无成功接口');

    // 4) 判定
    const v = judge(pingMs, results);
    set(3, v.short, v.tone, v.shortSub);
    return v;
  }

  function judge(pingMs, results) {
    const direct = isDirect();
    const cfg = Config.get();
    const connName = direct ? '直连测试' : '<code>/ping</code>';
    const connUrl = direct ? U.esc(cfg.directBase) : U.esc(cfg.workerUrl);
    const okPings = pingMs.filter(v => typeof v === 'number' && isFinite(v));
    const pingMed = okPings.length ? okPings.slice().sort((a, b) => a - b)[Math.floor(okPings.length / 2)] : null;
    const okData = results.filter(r => r.ok);
    const dataAvg = okData.length ? okData.reduce((s, r) => s + r.ms, 0) / okData.length : null;
    const failData = results.filter(r => !r.ok);

    if (pingMed === null) {
      return {
        tone: 'bad', short: direct ? '闲管家源站不可达' : '中转服务不可达', shortSub: '连通性测试全部失败',
        title: direct ? '无法连接闲管家源站' : '无法连接中转服务',
        html: '3 次' + connName + '全部失败，说明当前网络到 <b>' + connUrl + '</b> 不通（可能网络中断、代理异常' + (direct ? '、接口地址填错，或 AppKey / AppSecret 不正确' : '、中转服务未部署或域名失效') + '）。请先检查网络，或打开右上角「系统设置」核对连接参数。'
      };
    }
    let tail = '';
    if (state.force && !direct) tail += '<br>本次勾选了「强制回源」，所有业务请求带 <code>X-Force-Refresh</code> 绕过了中转服务的边缘缓存，耗时天然高于日常访问。';
    if (failData.length) tail += '<br>有 ' + failData.length + ' 个接口请求失败：' + U.esc(failData.map(f => f.name).join('、')) + '，可能是源站限流或连接被重置（新版已对只读请求自动重试 1 次）。';

    if (pingMed > 1000) {
      return {
        tone: 'bad', short: '网络线路慢', shortSub: '连通性中位数 ' + U.ms(pingMed),
        title: direct ? '瓶颈在「本机 → 闲管家源站」的网络链路，不是网页本身' : '瓶颈在「本机 → Cloudflare 边缘」的网络链路，不是网页本身',
        html: '最轻的一次' + connName + '中位数就要 <b>' + U.ms(pingMed) + '</b>（最快 ' + U.ms(Math.min.apply(null, okPings)) + '，最慢 ' + U.ms(Math.max.apply(null, okPings)) + '），' + (direct ? '它只查 1 条商品数据，已经是负担最小的请求。' : '它不查数据库、不调闲管家接口。') +
          '这意味着无论前端怎么写，每次请求都要先付出这段网络耗时；旧版还会一次并发多个请求并整行重绘，所以体感更卡。' +
          (direct ? '建议：换一条网络 / 关闭或更换代理线路后再测；若线路无法改变，新版通过本地缓存先显示旧数据来减少等待。' : '建议：换一条网络/关闭或更换代理线路，或把 Pages 自定义域名 / Worker 接入对国内更友好的线路后再测。') +
          (dataAvg !== null ? '<br>业务接口平均 <b>' + U.ms(dataAvg) + '</b>，其中约 ' + U.ms(pingMed) + ' 是这段链路的基础耗时。' : '') + tail
      };
    }
    if (dataAvg !== null && dataAvg > Math.max(1500, pingMed * 3)) {
      return {
        tone: 'warn', short: direct ? '源站接口偏慢' : '接口回源慢', shortSub: '连通性 ' + U.ms(pingMed) + ' · 业务平均 ' + U.ms(dataAvg),
        title: direct ? '链路正常，慢在闲管家源站业务接口本身' : '中转服务连通正常，慢在业务接口（回源闲管家或缓存未命中）',
        html: '连通性' + connName + '中位数仅 <b>' + U.ms(pingMed) + '</b>，但 5 个业务接口平均 <b>' + U.ms(dataAvg) + '</b>。' +
          (direct ? '说明瓶颈在闲管家源站处理列表查询这一段，直连已经是最短路径。' : '说明瓶颈在中转服务调用闲管家源站接口这一段（或请求没有命中边缘缓存）。') +
          '<br>新版已做的缓解：本地 5 分钟缓存 + 过期时先显示旧数据再后台同步；只读接口自动去重；失败自动重试 1 次；不再为列表预取全部详情。' +
          (direct ? '若想进一步提速，可调大「本地缓存（分钟）」，或减少每页条数。' : '若想进一步提速，可在 Cloudflare 端核对 CACHE_TTL_SECONDS 与 X-Proxy-Cache 命中情况。') + tail
      };
    }
    if (pingMed > 500) {
      return {
        tone: 'warn', short: '链路偏慢', shortSub: '连通性中位数 ' + U.ms(pingMed) + (dataAvg !== null ? ' · 业务平均 ' + U.ms(dataAvg) : ''),
        title: '当前响应偏慢，但仍在可用范围',
        html: '连通性中位数 <b>' + U.ms(pingMed) + '</b>' + (dataAvg !== null ? '，业务接口平均 <b>' + U.ms(dataAvg) + '</b>' : '') + '。' +
          '新版通过缓存秒开、骨架屏、非阻塞提示降低了体感卡顿；若持续偏慢，建议优先排查网络线路。' + tail
      };
    }
    return {
      tone: 'good', short: '响应正常', shortSub: '连通性 ' + U.ms(pingMed) + (dataAvg !== null ? ' · 业务平均 ' + U.ms(dataAvg) : ''),
      title: '链路与接口响应正常',
      html: '连通性中位数 <b>' + U.ms(pingMed) + '</b>' + (dataAvg !== null ? '，业务接口平均 <b>' + U.ms(dataAvg) + '</b>' : '') + '。' +
        '如果仍觉得旧版卡，问题主要在前端（预取重绘、毛玻璃开销、整页跳转、阻塞弹窗），新版已针对这些点重写。' + tail
    };
  }

  function renderResults(pingMs, results) {
    const root = state.root;
    if (!root) return;
    const rowsEl = root.querySelector('#dRows');
    const timeEl = root.querySelector('#dTime');
    const verdictEl = root.querySelector('#dVerdict');
    const all = [];
    const okPings = pingMs.filter(v => typeof v === 'number' && isFinite(v));
    const pingMed = okPings.length ? okPings.slice().sort((a, b) => a - b)[Math.floor(okPings.length / 2)] : null;
    const direct = isDirect();
    all.push({
      name: direct ? '连通性（直连商品接口，中位数）' : '连通性 /ping（中位数）',
      ms: pingMed, ok: pingMed !== null, bytes: 2,
      note: direct ? 'POST /api/open/product/list { page: 1, page_size: 1 }' : '/ping'
    });
    results.forEach(r => all.push(r));
    const maxMs = Math.max.apply(null, all.map(r => (r.ok ? r.ms : 0)).concat([3000]));

    rowsEl.innerHTML = all.map(r => {
      const ms = r.ok ? r.ms : 0;
      const pct = r.ok ? Math.max(2, Math.min(100, ms / maxMs * 100)) : 100;
      const tone = toneOf(ms, r.ok);
      return '<div class="d-row">' +
        '<div class="d-name" title="' + U.esc(r.note || r.name) + '">' + U.esc(r.name) + cacheTagHtml(r) + '</div>' +
        '<div class="d-bar-track"><div class="d-bar ' + (tone === 'green' ? '' : tone) + '" style="width:' + pct.toFixed(1) + '%"></div></div>' +
        '<div class="d-val"' + (r.ok ? '' : ' title="' + U.esc(r.error || '') + '"') + '>' + (r.ok ? U.ms(r.ms) : '失败') + '</div>' +
        '<div class="d-chip">' + chipOf(ms, r.ok) + '</div>' +
      '</div>';
    }).join('');

    if (timeEl) timeEl.textContent = '测速时间 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });

    const v = updateKpis(pingMs, results);
    if (verdictEl && v) {
      verdictEl.className = 'verdict ' + (v.tone === 'good' ? 'good' : v.tone === 'warn' ? 'warn' : v.tone === 'bad' ? 'bad' : '');
      verdictEl.innerHTML = U.icon(v.tone === 'good' ? 'check' : 'alert') +
        '<div><b>' + U.esc(v.title) + '</b><br>' + v.html + '</div>';
    }
  }

  async function runTests() {
    if (state.running) return;
    const root = state.root;
    if (!root) return;
    state.running = true;
    state.force = false;
    const forceElRun = root.querySelector('#dForce');   // 直连通道不渲染该复选框
    if (forceElRun) state.force = !!forceElRun.checked;
    const btn = root.querySelector('[data-act="run"]');
    const oldHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>测速中…';
    const verdictEl = root.querySelector('#dVerdict');
    const setStep = function (txt) {
      verdictEl.className = 'verdict';
      verdictEl.innerHTML = U.icon('clock') + '<div>' + U.esc(txt) + '</div>';
    };

    const pingMs = [];
    const results = [];
    const direct = isDirect();
    state.ping = pingMs;
    state.results = results;

    try {
      for (let i = 0; i < 3; i++) {
        setStep('正在测试' + (direct ? '直连连通性（商品列表 page_size=1）' : '连通性 /ping') + '（' + (i + 1) + ' / 3）…');
        try {
          const ms = await Api.ping({ timeout: 8000 });
          pingMs.push(ms);
        } catch (e) {
          pingMs.push(null);
        }
        if (i < 2) await new Promise(r => setTimeout(r, 150));
      }
      for (let i = 0; i < TESTS.length; i++) {
        const t = TESTS[i];
        setStep('正在测试 ' + t.name + '（' + (i + 1) + ' / ' + TESTS.length + '）…');
        const t0 = (performance.now ? performance.now() : Date.now());
        try {
          const r = await Api.raw(t.path, t.body, { force: (!direct && state.force), retry: false, noDedupe: true, timeout: 30000 });
          results.push({ name: t.name, note: t.path, ms: r.ms, ok: true, bytes: r.bytes, cache: r.proxyCache || '', age: r.proxyAge || '' });
        } catch (e) {
          const ms = (e && typeof e.ms === 'number' && e.ms > 0) ? e.ms : ((performance.now ? performance.now() : Date.now()) - t0);
          results.push({ name: t.name, note: t.path, ms: ms, ok: false, bytes: 0, error: Api.message(e) });
        }
        await new Promise(r => setTimeout(r, 120));
      }
      if (state.mounted) renderResults(pingMs, results);
      Toast.success('测速完成');
    } finally {
      state.running = false;
      if (state.mounted && btn) { btn.disabled = false; btn.innerHTML = oldHtml; }
    }
  }

  /* ---------- 请求日志 ---------- */
  function renderLog() {
    const root = state.root;
    if (!root) return;
    const wrap = root.querySelector('#dLog');
    const countEl = root.querySelector('#dLogCount');
    if (!wrap) return;
    const logs = Api.logs.slice(0, 40);
    if (countEl) countEl.textContent = logs.length ? '最近 ' + logs.length + ' 条（最多保留 60 条）' : '';
    if (!logs.length) {
      wrap.innerHTML = '<div class="muted" style="padding:16px;font-size:12.5px">暂无请求记录。在其它页面操作或点击上方「开始测速」后，这里会实时显示每次接口调用的耗时。</div>';
      return;
    }
    const rows = logs.map(l => {
      const d = new Date(l.at);
      const time = U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes()) + ':' + U.pad2(d.getSeconds());
      let short = l.path;
      if (l.path !== '/ping') short = l.path.replace(/^\/api\/open\//, '');
      return '<div class="log-row">' +
        '<span class="log-time">' + time + '</span>' +
        '<span class="log-path" title="' + U.esc(l.path) + '">' + (l.write ? '<span class="w">写</span>' : '') + (l.forced && !l.write ? '<span class="f">强制</span>' : '') + U.esc(short) + '</span>' +
        '<span class="log-ms" style="color:' + (!l.ok ? 'var(--red)' : l.ms < 800 ? 'var(--green)' : l.ms < 2000 ? '#c2740b' : 'var(--red)') + '">' + U.ms(l.ms) + '</span>' +
        '<span class="log-size">' + (l.bytes ? (l.bytes > 1024 ? (l.bytes / 1024).toFixed(1) + 'K' : l.bytes + 'B') : '—') + '</span>' +
        '<span class="log-ok">' + (l.ok ? UI.badge('成功', 'green') : '<span title="' + U.esc(l.error || '') + '">' + UI.badge('失败', 'red') + '</span>') + '</span>' +
      '</div>';
    }).join('');
    wrap.innerHTML = '<div class="log-row head"><span>时间</span><span>接口</span><span style="text-align:right">耗时</span><span style="text-align:right">大小</span><span style="justify-self:end">结果</span></div>' + rows;
  }

  function scheduleLog() {
    if (state.logTimer) return;
    state.logTimer = setTimeout(function () {
      state.logTimer = null;
      if (state.mounted) renderLog();
    }, 120);
  }

  function mount(root) {
    state.root = root;
    state.mounted = true;
    state.running = false;
    state.ping = [];
    state.results = [];
    state.force = !!Config.get().diagForce;
    root.innerHTML = shellHtml();
    const forceEl = root.querySelector('#dForce');
    if (forceEl) forceEl.checked = false;   // 直连模式下不渲染 #dForce

    root.addEventListener('click', function (e) {
      const actEl = e.target.closest('[data-act]');
      if (!actEl || !root.contains(actEl)) return;
      const act = actEl.dataset.act;
      if (act === 'run') { runTests(); }
      else if (act === 'clear-log') { Api.clearLogs(); renderLog(); scheduleLog(); }
    });

    renderLog();
    state.unsub = Api.subscribe(scheduleLog);
  }

  function unmount() {
    state.mounted = false;
    if (state.unsub) { try { state.unsub(); } catch (e) {} state.unsub = null; }
    if (state.logTimer) { clearTimeout(state.logTimer); state.logTimer = null; }
  }

  X.Pages = X.Pages || {};
  X.Pages.diag = {
    title: '网络诊断',
    subtitle: '测出到底是网络线路、中转服务还是接口在慢',
    mount: mount,
    unmount: unmount,
    refresh: function () { return Promise.resolve(); }
  };
})(window.XGJ = window.XGJ || {});
