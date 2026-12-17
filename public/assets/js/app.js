/* 应用壳：路由、侧栏/Tab 高亮、顶栏耗时指示、全局刷新、系统设置 */
(function (X) {
  'use strict';
  const U = X.U, UI = X.UI, Api = X.Api, Config = X.Config, Toast = X.Toast, Modal = X.Modal;
  const Native = X.Native || { isNative: false, route: function () {}, overlay: function () {} };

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

  /* ================= 顶部进度条 ================= */
  let tpEl = null, tpTimer = null, tpPending = false;
  function tpStart() {
    if (!tpEl) { tpEl = document.createElement('div'); tpEl.className = 'top-progress'; document.body.appendChild(tpEl); }
    clearTimeout(tpTimer);
    tpPending = true;
    tpEl.classList.add('is-on');
  }
  function tpDone(delay) {
    tpPending = false;
    clearTimeout(tpTimer);
    tpTimer = setTimeout(function () { if (tpEl) tpEl.classList.remove('is-on'); }, delay == null ? 220 : delay);
  }

  /* ================= 命令面板（Ctrl / ⌘ + K） ================= */
  const Palette = (function () {
    let overlay = null, input = null, list = null, flat = [], active = 0, opened = false, lastFocus = null;

    function buildEntries() {
      const cur = current ? current.key : '';
      const pages = [
        { key: 'products', icon: 'box2', title: '商品管理', sub: '商品上下架、改价改库存、多规格维护', kw: 'products shangpin goods' },
        { key: 'orders', icon: 'receipt', title: '订单管理', sub: '订单查询、状态筛选与详情查看', kw: 'orders dingdan' },
        { key: 'refunds', icon: 'refund', title: '售后管理', sub: '退款 / 退货申请处理与进度跟踪', kw: 'refunds shouhou tuikuan' },
        { key: 'kami', icon: 'ticket', title: '卡密管理', sub: '卡种维护、批量添加卡密库存与分类管理', kw: 'kami kucun stock' },
        { key: 'diag', icon: 'activity', title: '网络诊断', sub: '测出链路、中转服务还是接口在慢', kw: 'diag zhenduan wangluo' }
      ];
      const out = pages.map(function (p) {
        return { group: '页面', icon: p.icon, title: p.title, sub: p.sub, kw: p.kw, cur: p.key === cur, run: function () { location.hash = '#/' + p.key; } };
      });
      out.push({ group: '操作', icon: 'refresh', title: '刷新当前页', sub: '强制回源刷新当前页面数据', kw: 'refresh shuaxin', run: function () { refreshCurrent(); } });
      out.push({ group: '操作', icon: 'settings', title: '系统设置', sub: '请求方式、访问口令、分页与缓存', kw: 'settings shezhi config', run: function () { openSettings(); } });
      out.push({ group: '操作', icon: 'plus', title: '快速添加卡密库存', sub: '打开独立的卡密管理页', kw: 'stock add kami jia kucun', run: function () { location.href = 'stock.html'; } });
      return out;
    }

    function ensureDom() {
      if (overlay) return;
      overlay = document.createElement('div');
      overlay.className = 'palette-overlay';
      overlay.innerHTML =
        '<div class="palette" role="dialog" aria-modal="true" aria-label="快速跳转">' +
          '<div class="palette-input-row">' + U.icon('search') +
            '<input class="palette-input" type="text" placeholder="搜索页面或操作…" autocomplete="off" spellcheck="false" aria-label="搜索页面或操作">' +
            '<kbd>Esc</kbd>' +
          '</div>' +
          '<div class="palette-list" role="listbox"></div>' +
          '<div class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span></div>' +
        '</div>';
      document.body.appendChild(overlay);
      input = overlay.querySelector('.palette-input');
      list = overlay.querySelector('.palette-list');
      input.addEventListener('input', function () { active = 0; paint(); });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
        else if (e.key === 'Enter') { e.preventDefault(); runActive(); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'Tab') { e.preventDefault(); }
      });
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
      list.addEventListener('mousemove', function (e) {
        const el = e.target.closest('.palette-item');
        if (!el) return;
        const i = parseInt(el.dataset.idx, 10);
        if (isFinite(i) && i !== active) { active = i; paintActive(); }
      });
      list.addEventListener('click', function (e) {
        const el = e.target.closest('.palette-item');
        if (!el) return;
        const i = parseInt(el.dataset.idx, 10);
        if (isFinite(i) && flat[i]) {
          const fn = flat[i].run;
          close(function () { try { fn(); } catch (err) { console.error(err); } });
        }
      });
    }

    function paint() {
      const q = String(input.value || '').trim().toLowerCase();
      const parts = q ? q.split(/\s+/) : [];
      const all = buildEntries();
      flat = all.filter(function (it) {
        if (!parts.length) return true;
        const hay = (it.title + ' ' + it.sub + ' ' + it.kw + ' ' + it.group).toLowerCase();
        return parts.every(function (p) { return hay.indexOf(p) !== -1; });
      });
      if (active >= flat.length) active = flat.length ? flat.length - 1 : 0;
      if (active < 0) active = 0;
      if (!flat.length) {
        list.innerHTML = '<div class="palette-empty">没有匹配的页面或操作<br>试试「商品 / 订单 / 卡密 / 设置 / 刷新」</div>';
        return;
      }
      let html = '', lastGroup = '';
      flat.forEach(function (it, idx) {
        if (it.group !== lastGroup) { html += '<div class="palette-group">' + it.group + '</div>'; lastGroup = it.group; }
        html += '<button type="button" class="palette-item' + (idx === active ? ' is-active' : '') + '" role="option" data-idx="' + idx + '">' +
          '<span class="p-ico">' + U.icon(it.icon) + '</span>' +
          '<span class="p-text"><span class="p-title">' + U.esc(it.title) + '</span><span class="p-sub">' + U.esc(it.sub) + '</span></span>' +
          (it.cur ? '<span class="p-key">当前</span>' : '') +
        '</button>';
      });
      list.innerHTML = html;
      paintActive();
    }

    function paintActive() {
      const els = list.querySelectorAll('.palette-item');
      for (let i = 0; i < els.length; i++) els[i].classList.toggle('is-active', Number(els[i].dataset.idx) === active);
      const cur = list.querySelector('.palette-item.is-active');
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
    }

    function move(d) {
      if (!flat.length) return;
      active = (active + d + flat.length) % flat.length;
      paintActive();
    }

    function runActive() {
      const it = flat[active];
      if (!it) return;
      const fn = it.run;
      close(function () { try { fn(); } catch (e) { console.error(e); } });
    }

    function open() {
      ensureDom();
      if (opened) { try { input.focus({ preventScroll: true }); } catch (e) {} return; }
      opened = true;
      Native.overlay('palette', true);
      lastFocus = document.activeElement;
      input.value = '';
      active = 0;
      document.documentElement.classList.add('no-scroll');
      paint();
      requestAnimationFrame(function () { if (overlay) overlay.classList.add('is-open'); });
      setTimeout(function () { try { input.focus({ preventScroll: true }); } catch (e) {} }, 30);
    }

    function close(after) {
      if (!opened) { if (after) after(); return; }
      opened = false;
      Native.overlay('palette', false);
      if (overlay) overlay.classList.remove('is-open');
      document.documentElement.classList.remove('no-scroll');
      const focusEl = lastFocus;
      lastFocus = null;
      setTimeout(function () {
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        overlay = null; input = null; list = null;
        if (after) { after(); return; }
        if (focusEl && focusEl.isConnected && typeof focusEl.focus === 'function') {
          try { focusEl.focus({ preventScroll: true }); } catch (e) {}
        }
      }, 180);
    }

    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (opened) close(); else open();
      }
    });

    return {
      open: open,
      close: close,
      toggle: function () { if (opened) close(); else open(); }
    };
  })();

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
    tpStart();
    try {
      await current.def.refresh();
    } catch (e) {
      Toast.error('刷新失败：' + Api.message(e));
    } finally {
      refreshBusy = false;
      setRefreshBusy(false);
      tpDone(80);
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
    tpStart();
    const view = document.getElementById('view');
    view.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'page';
    view.appendChild(el);

    markNav(key);
    document.getElementById('pageTitle').textContent = def.title;
    const subEl = document.getElementById('pageSubtitle');
    if (subEl) subEl.textContent = def.subtitle || '';
    document.title = def.title + ' · 闲管家工作台';

    current = { key: key, def: def, el: el };
    try { Native.route(key); } catch (e) {}
    try {
      def.mount(el);
    } catch (e) {
      console.error('页面挂载失败', e);
      view.innerHTML = UI.errorBox('页面初始化失败：' + (e && e.message || e));
    }
    window.scrollTo(0, 0);
    setTimeout(function () { if (tpPending) tpDone(0); }, 420);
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
      subtitle: '',
      size: 'md',
      body: '' +
        '<div class="settings-section">' +
          '<h4>连接</h4>' +
          '<div class="form-grid">' +
            '<div class="field span-all"><label for="setChannel">请求方式</label>' +
              '<select class="select" id="setChannel">' +
                '<option value="worker"' + (cfg.channel !== 'direct' ? ' selected' : '') + '>Cloudflare Pages 中转</option>' +
                '<option value="direct"' + (cfg.channel === 'direct' ? ' selected' : '') + '>浏览器直连</option>' +
              '</select></div>' +
          '</div>' +

          '<div id="setDirectFields" style="margin-top:12px">' +
            '<div class="form-grid">' +
              '<div class="field span-all"><label for="setDirectBase">接口地址</label>' +
                '<input class="input" id="setDirectBase" type="url" value="' + esc(cfg.directBase) + '" placeholder="https://open.goofish.pro" spellcheck="false"></div>' +
              '<div class="field"><label for="setAppKey">AppKey</label>' +
                '<input class="input" id="setAppKey" type="text" value="' + esc(cfg.appKey) + '" placeholder="AppKey" spellcheck="false" autocomplete="off"></div>' +
              '<div class="field"><label for="setAppSecret">AppSecret</label>' +
                '<div style="display:flex;gap:8px">' +
                  '<input class="input" id="setAppSecret" type="password" value="' + esc(cfg.appSecret) + '" placeholder="AppSecret" spellcheck="false" autocomplete="off">' +
                  '<button type="button" class="btn btn-ghost btn-sm" data-act="toggle-secret" style="flex:none">显示</button>' +
                '</div></div>' +
            '</div>' +
          '</div>' +

          '<div id="setWorkerFields" style="margin-top:12px">' +
            '<div class="form-grid">' +
              '<div class="field span-all"><label for="setWorker">中转地址</label>' +
                '<input class="input" id="setWorker" type="url" value="' + esc(cfg.workerUrl) + '" placeholder="留空 = 当前站点" spellcheck="false"></div>' +
              '<div class="field"><label for="setAccessToken">访问口令</label>' +
                '<input class="input" id="setAccessToken" type="password" value="' + esc(cfg.accessToken) + '" placeholder="未设置可留空" spellcheck="false" autocomplete="off"></div>' +
            '</div>' +
          '</div>' +

          '<div class="form-grid" style="margin-top:12px">' +
            '<div class="field"><label for="setStore">店铺名称</label>' +
              '<input class="input" id="setStore" type="text" value="' + esc(cfg.storeName) + '" placeholder="店铺昵称"></div>' +
          '</div>' +
          '<div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<button type="button" class="btn btn-ghost btn-sm" data-act="test-conn">' + U.icon('bolt') + '测试连接</button>' +
            '<span class="toolbar-note" id="setTestResult"></span>' +
          '</div>' +
        '</div>' +
        '<div class="settings-section">' +
          '<h4>缓存与分页</h4>' +
          '<div class="form-grid cols-3">' +
            '<div class="field"><label for="setTtl">本地缓存（分钟）</label><input class="input" id="setTtl" type="number" min="0" max="120" value="' + esc(cfg.cacheTtlMin) + '"></div>' +
            '<div class="field"><label for="setProdSize">商品每页</label><select class="select" id="setProdSize">' + sizeOpts([10, 20, 50], cfg.productPageSize) + '</select></div>' +
            '<div class="field"><label for="setOrderSize">订单每页</label><select class="select" id="setOrderSize">' + sizeOpts([20, 50], cfg.orderPageSize) + '</select></div>' +
            '<div class="field"><label for="setKamiSize">卡密每页</label><select class="select" id="setKamiSize">' + sizeOpts([20, 50], cfg.kamiPageSize) + '</select></div>' +
          '</div>' +
          '<div class="check-row" style="margin-top:12px">' +
            '<label class="check"><input type="checkbox" id="setThumb"' + (cfg.autoThumb !== false ? ' checked' : '') + '><span>自动加载商品缩略图</span></label>' +
            '<label class="check"><input type="checkbox" id="setForce"' + (cfg.forceOnRefresh !== false ? ' checked' : '') + '><span>刷新时跳过缓存</span></label>' +
          '</div>' +
          '<div style="margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<button type="button" class="btn btn-danger-soft btn-sm" data-act="clear-cache">' + U.icon('trash') + '清空本地缓存</button>' +
          '</div>' +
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
        const testBtn = c.body.querySelector('[data-act="test-conn"]');
        const testResult = c.body.querySelector('#setTestResult');

        function syncChannel() {
          const direct = channelSel.value === 'direct';
          directBox.style.display = direct ? '' : 'none';
          workerBox.style.display = direct ? 'none' : '';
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

  /* ================= 回到顶部 ================= */
  function initBackTop() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'back-top';
    btn.setAttribute('aria-label', '回到顶部');
    btn.title = '回到顶部';
    btn.innerHTML = U.icon('chevU');
    document.body.appendChild(btn);
    let raf = 0;
    function sync() {
      raf = 0;
      const y = window.scrollY || window.pageYOffset || 0;
      btn.classList.toggle('is-show', y > 420);
    }
    window.addEventListener('scroll', function () { if (!raf) raf = requestAnimationFrame(sync); }, { passive: true });
    btn.addEventListener('click', function () {
      try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
    });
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

    const cmdBtn = document.getElementById('cmdBtn');
    if (cmdBtn) cmdBtn.addEventListener('click', function () { Palette.open(); });
    const sideCmd = document.getElementById('sideCmd');
    if (sideCmd) sideCmd.addEventListener('click', function () { Palette.open(); });
    initBackTop();

    Api.subscribe(function (entry) { if (tpPending) tpDone(140); updatePill(entry); });
    updatePill(Api.latest());

    // 原生壳下拉刷新：走页面级强制刷新，而不是整页重载
    if (Native.isNative) {
      if (!window.XGJApp) window.XGJApp = {};
      window.XGJApp.refresh = function () { return refreshCurrent(); };
    }

    // 顶栏「最近接口」在未测速页也应立即有值：仅读取日志，不额外发请求
    route();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window.XGJ = window.XGJ || {});
