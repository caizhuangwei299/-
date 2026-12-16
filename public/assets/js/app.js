/* 应用壳：路由、侧栏/Tab 高亮、顶栏耗时指示、全局刷新、系统设置 */
(function (X) {
  'use strict';
  const U = X.U, UI = X.UI, Api = X.Api, Config = X.Config, Toast = X.Toast, Modal = X.Modal;

  const ROUTES = [
    { key: 'products', icon: 'box2' },
    { key: 'orders', icon: 'receipt' },
    { key: 'refunds', icon: 'refund' },
    { key: 'kami', icon: 'ticket' },
    { key: 'diag', icon: 'activity' }
  ];
  const ROUTE_KEYS = ROUTES.map(r => r.key);

  let current = null;          // { key, def, el }
  let refreshBusy = false;
  let refreshTimer = null;
  let refreshStart = 0;

  /* ================= 图标注入 & 店铺信息 ================= */
  function injectIcons() {
    U.$$('[data-ico]').forEach(el => { el.innerHTML = U.icon(el.dataset.ico); });
  }

  function updateStoreUI() {
    const cfg = Config.get();
    const name = String(cfg.storeName || '').trim() || '未设置';
    const nameEl = document.getElementById('storeName');
    const avatarEl = document.getElementById('storeAvatar');
    if (nameEl) nameEl.textContent = name;
    if (avatarEl) avatarEl.textContent = name.charAt(0) || '店';
  }

  /* ================= 顶栏耗时指示 ================= */
  function updatePill(entry) {
    const dot = document.getElementById('latencyDot');
    const txt = document.getElementById('latencyText');
    const pill = document.getElementById('latencyPill');
    if (!dot || !txt || !pill) return;
    if (!entry) {
      dot.className = 'dot idle';
      txt.textContent = '—';
      pill.title = '暂无请求记录，点击查看网络诊断';
      return;
    }
    if (!entry.ok) {
      dot.className = 'dot red';
      txt.textContent = '失败';
    } else {
      dot.className = 'dot ' + (entry.ms < 800 ? 'green' : (entry.ms < 2000 ? 'amber' : 'red'));
      txt.textContent = U.ms(entry.ms);
    }
    pill.title = (entry.write ? '写请求 ' : '') + entry.path + ' · ' + U.ms(entry.ms) +
      (entry.forced ? ' · 强制回源' : '') + (entry.ok ? '' : ' · ' + (entry.error || '失败')) +
      '，点击查看网络诊断';
  }

  /* ================= 全局刷新 ================= */
  function setRefreshBusy(on) {
    const btn = document.getElementById('globalRefresh');
    if (!btn) return;
    clearInterval(refreshTimer);
    refreshTimer = null;
    if (on) {
      refreshStart = (performance.now ? performance.now() : Date.now());
      btn.disabled = true;
      btn.classList.add('is-loading');
      const tick = function () {
        const el = ((performance.now ? performance.now() : Date.now()) - refreshStart) / 1000;
        btn.innerHTML = '<span class="spinner"></span>' + el.toFixed(1) + 's';
      };
      tick();
      refreshTimer = setInterval(tick, 200);
    } else {
      btn.disabled = false;
      btn.classList.remove('is-loading');
      btn.innerHTML = U.icon('refresh') + '<span>刷新</span>';
    }
  }

  async function refreshCurrent() {
    if (refreshBusy) return;
    if (!current || !current.def || typeof current.def.refresh !== 'function') return;
    refreshBusy = true;
    setRefreshBusy(true);
    try {
      await current.def.refresh();
    } catch (e) {
      Toast.error('刷新失败：' + Api.message(e));
    } finally {
      refreshBusy = false;
      setRefreshBusy(false);
    }
  }

  /* ================= 路由 ================= */
  function currentKeyFromHash() {
    const raw = String(location.hash || '').replace(/^#\/?/, '').split('?')[0].replace(/\/+$/, '');
    return ROUTE_KEYS.indexOf(raw) !== -1 ? raw : 'products';
  }

  function markNav(key) {
    U.$$('[data-route]').forEach(a => a.classList.toggle('is-active', a.dataset.route === key));
  }

  function route() {
    const key = currentKeyFromHash();
    if (current && current.key === key) return;
    if (current && typeof current.def.unmount === 'function') {
      try { current.def.unmount(); } catch (e) { console.error(e); }
    }
    const def = X.Pages[key];
    if (!def) { location.hash = '#/products'; return; }
    const view = document.getElementById('view');
    view.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'page';
    view.appendChild(el);

    markNav(key);
    document.getElementById('pageTitle').textContent = def.title;
    document.getElementById('pageSubtitle').textContent = def.subtitle || '';
    document.title = def.title + ' · 闲管家工作台';

    current = { key: key, def: def, el: el };
    try {
      def.mount(el);
    } catch (e) {
      console.error('页面挂载失败', e);
      view.innerHTML = UI.errorBox('页面初始化失败：' + (e && e.message || e));
    }
    window.scrollTo(0, 0);
  }

  /* ================= 设置 ================= */
  function cacheStats() {
    let count = 0, chars = 0;
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && k.indexOf('xgj:v1:') === 0) {
          count++;
          chars += (sessionStorage.getItem(k) || '').length;
        }
      }
    } catch (e) {}
    return { count: count, kb: Math.round(chars / 1024) };
  }

  function openSettings() {
    const cfg = Config.get();
    const esc = U.esc;
    const sizeOpts = (list, cur) => list.map(n => '<option value="' + n + '"' + (Number(cur) === n ? ' selected' : '') + '>' + n + ' 条</option>').join('');
    const stats = cacheStats();

    const modal = Modal.open({
      title: '系统设置',
      subtitle: '连接、缓存与性能选项',
      size: 'md',
      body: '' +
        '<div class="settings-section">' +
          '<h4>连接通道</h4>' +
          '<div class="form-grid">' +
            '<div class="field span-all"><label for="setChannel">请求方式</label>' +
              '<select class="select" id="setChannel">' +
                '<option value="worker"' + (cfg.channel !== 'direct' ? ' selected' : '') + '>经 Cloudflare Pages / Worker 中转（推荐 · 密钥只存服务端）</option>' +
                '<option value="direct"' + (cfg.channel === 'direct' ? ' selected' : '') + '>浏览器直连闲管家接口（本地签名 · 仅本机自用）</option>' +
              '</select>' +
              '<span class="field-hint" id="setChannelHint"></span></div>' +
          '</div>' +

          '<div id="setDirectFields" style="margin-top:12px">' +
            '<div class="form-grid">' +
              '<div class="field span-all"><label for="setDirectBase">闲管家接口地址</label>' +
                '<input class="input" id="setDirectBase" type="url" value="' + esc(cfg.directBase) + '" placeholder="https://open.goofish.pro" spellcheck="false"></div>' +
              '<div class="field"><label for="setAppKey">AppKey</label>' +
                '<input class="input" id="setAppKey" type="text" value="' + esc(cfg.appKey) + '" placeholder="闲管家开放平台 AppKey" spellcheck="false" autocomplete="off"></div>' +
              '<div class="field"><label for="setAppSecret">AppSecret</label>' +
                '<div style="display:flex;gap:8px">' +
                  '<input class="input" id="setAppSecret" type="password" value="' + esc(cfg.appSecret) + '" placeholder="闲管家开放平台 AppSecret" spellcheck="false" autocomplete="off">' +
                  '<button type="button" class="btn btn-ghost btn-sm" data-act="toggle-secret" style="flex:none">显示</button>' +
                '</div></div>' +
            '</div>' +
            '<div class="field-hint" style="margin-top:8px">签名在浏览器本地用 MD5 生成：md5(AppKey + "," + md5(body) + "," + timestamp + "," + AppSecret)。AppSecret 只保存在本机 localStorage；公开部署的页面请勿使用直连，改用中转通道。</div>' +
          '</div>' +

          '<div id="setWorkerFields" style="margin-top:12px">' +
            '<div class="form-grid">' +
              '<div class="field span-all"><label for="setWorker">中转地址</label>' +
                '<input class="input" id="setWorker" type="url" value="' + esc(cfg.workerUrl) + '" placeholder="留空 = 当前站点同源（Pages 部署无需填写）" spellcheck="false">' +
                '<span class="field-hint">留空时请求发往当前站点的 <code>/api/gw</code>（由 Pages Functions 处理）；填了独立 Worker 根地址则发往 <code>地址/api/gw</code>。</span></div>' +
              '<div class="field"><label for="setAccessToken">访问口令（可选）</label>' +
                '<input class="input" id="setAccessToken" type="password" value="' + esc(cfg.accessToken) + '" placeholder="服务端未设 ACCESS_TOKEN 则留空" spellcheck="false" autocomplete="off">' +
                '<span class="field-hint">对应服务端环境变量 <code>ACCESS_TOKEN</code>，用于防止别人白嫖你的接口额度；未设置则留空。</span></div>' +
            '</div>' +
          '</div>' +

          '<div class="form-grid" style="margin-top:12px">' +
            '<div class="field"><label for="setStore">店铺名称（user_name）</label>' +
              '<input class="input" id="setStore" type="text" value="' + esc(cfg.storeName) + '" placeholder="店铺昵称">' +
              '<span class="field-hint">上架、编辑商品时作为 publish_shop.user_name 提交</span></div>' +
          '</div>' +
          '<div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<button type="button" class="btn btn-ghost btn-sm" data-act="test-conn">' + U.icon('bolt') + '测试连接</button>' +
            '<span class="toolbar-note" id="setTestResult"></span>' +
          '</div>' +
        '</div>' +
        '<div class="settings-section">' +
          '<h4>性能与缓存</h4>' +
          '<div class="form-grid cols-3">' +
            '<div class="field"><label for="setTtl">本地缓存（分钟）</label><input class="input" id="setTtl" type="number" min="0" max="120" value="' + esc(cfg.cacheTtlMin) + '"></div>' +
            '<div class="field"><label for="setProdSize">商品每页</label><select class="select" id="setProdSize">' + sizeOpts([10, 20, 50], cfg.productPageSize) + '</select></div>' +
            '<div class="field"><label for="setOrderSize">订单每页</label><select class="select" id="setOrderSize">' + sizeOpts([20, 50], cfg.orderPageSize) + '</select></div>' +
            '<div class="field"><label for="setKamiSize">卡密每页</label><select class="select" id="setKamiSize">' + sizeOpts([20, 50], cfg.kamiPageSize) + '</select></div>' +
          '</div>' +
          '<div class="check-row" style="margin-top:12px">' +
            '<label class="check"><input type="checkbox" id="setThumb"' + (cfg.autoThumb !== false ? ' checked' : '') + '><span>自动懒加载商品缩略图（每个商品 1 次详情请求）</span></label>' +
          '</div>' +
          '<div class="check-row" style="margin-top:8px">' +
            '<label class="check"><input type="checkbox" id="setForce"' + (cfg.forceOnRefresh !== false ? ' checked' : '') + '><span>手动刷新时绕过缓存重新请求（数据更新更及时，但更慢；直连模式无缓存可绕）</span></label>' +
          '</div>' +
          '<div style="margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<button type="button" class="btn btn-danger-soft btn-sm" data-act="clear-cache">' + U.icon('trash') + '清空本地缓存</button>' +
            '<span class="toolbar-note" id="setCacheInfo">当前会话缓存 ' + stats.count + ' 项，约 ' + stats.kb + ' KB</span>' +
          '</div>' +
          '<div class="field-hint" style="margin-top:8px">缓存只存在当前浏览器标签页的 sessionStorage 中，关闭标签页自动清除；写操作成功后会自动失效。</div>' +
        '</div>',
      footer:
        '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="save">' + U.icon('check') + '保存设置</button>',
      onMount: function (c) {
        const $ = sel => c.body.querySelector(sel);
        c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));

        const channelSel = c.body.querySelector('#setChannel');
        const directBox = c.body.querySelector('#setDirectFields');
        const workerBox = c.body.querySelector('#setWorkerFields');
        const chanHint = c.body.querySelector('#setChannelHint');
        const testBtn = c.body.querySelector('[data-act="test-conn"]');
        const testResult = c.body.querySelector('#setTestResult');

        function syncChannel() {
          const direct = channelSel.value === 'direct';
          directBox.style.display = direct ? '' : 'none';
          workerBox.style.display = direct ? 'none' : '';
          chanHint.textContent = direct
            ? '浏览器直接向闲管家源站发请求（POST /api/open/…），在本机用 MD5 生成 appid + timestamp + sign，不经过中转；只建议在本机自用时使用。'
            : '请求先发到 Cloudflare Pages Function（或 Worker）的 /api/gw，由服务端加签、缓存后转发闲管家；AppKey / AppSecret 只保存在 Cloudflare 环境变量里，前端不含密钥。';
          testResult.textContent = '';
        }
        channelSel.addEventListener('change', syncChannel);
        syncChannel();

        const secretInput = c.body.querySelector('#setAppSecret');
        c.body.querySelector('[data-act="toggle-secret"]').addEventListener('click', function () {
          const show = secretInput.type === 'password';
          secretInput.type = show ? 'text' : 'password';
          this.textContent = show ? '隐藏' : '显示';
        });

        testBtn.addEventListener('click', function () {
          testResult.style.color = 'var(--text-3)';
          if (channelSel.value === 'direct') {
            const over = {
              directBase: $('#setDirectBase').value.trim().replace(/\/+$/, ''),
              appKey: $('#setAppKey').value.trim(),
              appSecret: $('#setAppSecret').value.trim()
            };
            if (!/^https?:\/\//i.test(over.directBase)) { Toast.error('接口地址需以 http:// 或 https:// 开头'); $('#setDirectBase').focus(); return; }
            if (!over.appKey) { Toast.error('请填写 AppKey'); $('#setAppKey').focus(); return; }
            if (!over.appSecret) { Toast.error('请填写 AppSecret'); $('#setAppSecret').focus(); return; }
            testResult.textContent = '测试中…';
            Api.testDirect(over)
              .then(function (ms) {
                testResult.style.color = 'var(--green)';
                testResult.textContent = '直连成功 · 签名校验通过 · ' + U.ms(ms) + '（商品列表 page_size=1）';
              })
              .catch(function (err) {
                testResult.style.color = 'var(--red)';
                testResult.textContent = '直连失败：' + Api.message(err);
              });
            return;
          }
          const base = $('#setWorker').value.trim().replace(/\/+$/, '');
          if (base && !/^https?:\/\//i.test(base)) { Toast.error('中转地址需以 http:// 或 https:// 开头，或留空使用当前站点'); $('#setWorker').focus(); return; }
          const token = $('#setAccessToken').value.trim();
          testResult.style.color = 'var(--text-3)';
          testResult.textContent = '测试中…';
          const t0 = (performance.now ? performance.now() : Date.now());
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 9000);
          fetch(base + '/ping?t=' + Date.now(), {
            cache: 'no-store',
            signal: ctrl.signal,
            headers: token ? { 'X-Access-Token': token } : {}
          })
            .then(r => r.text().then(text => ({ ok: r.ok, status: r.status, text: text })))
            .then(res => {
              clearTimeout(timer);
              const ms = Math.round((performance.now ? performance.now() : Date.now()) - t0);
              if (res.ok && /ok/i.test(res.text.slice(0, 20))) {
                testResult.style.color = 'var(--green)';
                testResult.textContent = '中转连接成功 · /ping ' + U.ms(ms);
              } else if (res.status === 401) {
                testResult.style.color = 'var(--red)';
                testResult.textContent = '中转在线，但访问口令不正确或未填写';
              } else {
                testResult.style.color = 'var(--amber)';
                testResult.textContent = '有响应但内容不像中转服务（HTTP ' + res.status + '，耗时 ' + U.ms(ms) + '）';
              }
            })
            .catch(() => {
              clearTimeout(timer);
              testResult.style.color = 'var(--red)';
              testResult.textContent = '连接失败：超时或无法访问该地址' + (base ? '' : '（本地文件打开时请填写已部署的 Pages 地址，或改用直连）');
            });
        });

        c.body.querySelector('[data-act="clear-cache"]').addEventListener('click', function () {
          U.Cache.clearAll();
          const s = cacheStats();
          c.body.querySelector('#setCacheInfo').textContent = '当前会话缓存 ' + s.count + ' 项，约 ' + s.kb + ' KB';
          Toast.success('本地缓存已清空');
        });

        c.foot.querySelector('[data-act="save"]').addEventListener('click', function () {
          const channel = channelSel.value === 'direct' ? 'direct' : 'worker';
          const directBase = $('#setDirectBase').value.trim().replace(/\/+$/, '');
          const appKey = $('#setAppKey').value.trim();
          const appSecret = $('#setAppSecret').value.trim();
          const workerUrl = $('#setWorker').value.trim().replace(/\/+$/, '');
          const accessToken = $('#setAccessToken').value.trim();
          const storeName = $('#setStore').value.trim();
          const ttl = parseInt($('#setTtl').value, 10);
          const prodSize = parseInt($('#setProdSize').value, 10);
          const orderSize = parseInt($('#setOrderSize').value, 10);
          const kamiSize = parseInt($('#setKamiSize').value, 10);
          if (channel === 'direct') {
            if (!/^https?:\/\//i.test(directBase)) { Toast.error('闲管家接口地址需以 http:// 或 https:// 开头'); $('#setDirectBase').focus(); return; }
            if (!appKey) { Toast.error('请填写 AppKey'); $('#setAppKey').focus(); return; }
            if (!appSecret) { Toast.error('请填写 AppSecret'); $('#setAppSecret').focus(); return; }
          } else if (workerUrl && !/^https?:\/\//i.test(workerUrl)) {
            Toast.error('中转地址需以 http:// 或 https:// 开头，或留空使用当前站点同源'); $('#setWorker').focus(); return;
          }
          if (!storeName) { Toast.error('请填写店铺名称'); $('#setStore').focus(); return; }
          if (!isFinite(ttl) || ttl < 0) { Toast.error('本地缓存时间需为不小于 0 的整数（分钟）'); $('#setTtl').focus(); return; }

          const old = Config.get();
          const patch = {
            channel: channel,
            directBase: directBase,
            appKey: appKey,
            appSecret: appSecret,
            workerUrl: workerUrl,
            accessToken: accessToken,
            storeName: storeName,
            cacheTtlMin: ttl,
            productPageSize: prodSize,
            orderPageSize: orderSize,
            kamiPageSize: kamiSize,
            autoThumb: $('#setThumb').checked,
            forceOnRefresh: $('#setForce').checked
          };
          Config.set(patch);
          updateStoreUI();
          const needReset = old.channel !== patch.channel || old.directBase !== patch.directBase ||
            old.appKey !== patch.appKey || old.appSecret !== patch.appSecret ||
            old.workerUrl !== patch.workerUrl || old.accessToken !== patch.accessToken;
          if (needReset) U.Cache.clearAll();
          c.close('saved');
          Toast.success('设置已保存');
          // 重新挂载当前页，让每页条数、缓存时间、缩略图开关立即生效
          if (current && typeof current.def.unmount === 'function') {
            try { current.def.unmount(); } catch (e) {}
          }
          const key = current ? current.key : 'products';
          current = null;
          markNav('');
          if (location.hash.replace(/^#\/?/, '').split('?')[0] !== key) location.hash = '#/' + key;
          else route();
        });
      }
    });
    return modal;
  }

  /* ================= 启动 ================= */
  function boot() {
    injectIcons();
    updateStoreUI();

    window.addEventListener('hashchange', route);

    const pill = document.getElementById('latencyPill');
    if (pill) pill.addEventListener('click', () => { location.hash = '#/diag'; });

    const globalRefresh = document.getElementById('globalRefresh');
    if (globalRefresh) globalRefresh.addEventListener('click', refreshCurrent);

    const chip = document.getElementById('storeChip');
    if (chip) chip.addEventListener('click', openSettings);
    const sideSettings = document.getElementById('sideSettings');
    if (sideSettings) sideSettings.addEventListener('click', openSettings);

    Api.subscribe(function (entry) { updatePill(entry); });
    updatePill(Api.latest());

    // 顶栏「最近接口」在未测速页也应立即有值：仅读取日志，不额外发请求
    route();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window.XGJ = window.XGJ || {});
