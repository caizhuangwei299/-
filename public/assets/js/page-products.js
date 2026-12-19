/* 商品管理：分页列表、状态筛选、置顶、懒加载缩略图、详情/编辑抽屉、规格就地改价改库存、上下架 */
(function (X) {
  'use strict';
  const U = X.U, UI = X.UI, Api = X.Api, Config = X.Config;
  const L = UI.Labels, Toast = X.Toast, Modal = X.Modal, Confirm = X.Confirm;

  const PIN_KEY = 'xgj:pins:v1';
  const DETAIL_TTL = 30 * 60 * 1000;
  const THUMB_CONCURRENCY = 2;
  const MAX_IMAGES = 9;

  /* ===== 新建商品（/api/open/product/create）字典与默认值 ===== */
  const CREATE_PREFS_KEY = 'xgj:create:v1';
  const MAX_SKUS = 30;
  const CAT_RENDER_LIMIT = 300;
  const BIZ_TYPES = [
    [2, '普通商品'], [0, '已验货'], [10, '验货宝'], [16, '品牌授权'], [19, '闲鱼严选'],
    [24, '闲鱼特卖'], [26, '品牌捡漏'], [35, '跨境商品'], [40, '酒旅商品']
  ];
  const SP_BIZ_TYPES = [
    [1, '手机'], [2, '潮品'], [3, '家电'], [8, '乐器'], [9, '3C数码'], [16, '奢品'], [17, '母婴'],
    [18, '美妆个护'], [19, '文玩/珠宝'], [20, '游戏电玩'], [21, '家居'], [22, '虚拟游戏'], [23, '租号'],
    [24, '图书'], [25, '卡券'], [27, '食品'], [28, '潮玩'], [29, '二手车'], [30, '宠植'],
    [31, '工艺礼品'], [33, '汽车服务'], [99, '其他']
  ];
  const STUFF_STATUSES = [
    [0, '无成色（普通商品）'], [100, '全新'], [99, '99新'], [95, '95新'], [90, '9新'], [80, '8新'], [70, '7新'], [60, '6新'], [50, '5新及以下'],
    [40, '未使用·中度瑕疵'], [30, '未使用·轻微瑕疵'], [20, '未使用·仅拆封'], [10, '未使用·准新'], [-1, '准新']
  ];
  const EXPRESS_WAYS = [[1, '包邮'], [3, '统一运费'], [5, '无需邮寄'], [2, '按距离计费']];

  function loadCreatePrefs() {
    try {
      const o = JSON.parse(localStorage.getItem(CREATE_PREFS_KEY) || '{}');
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function saveCreatePrefs(patch) {
    try { localStorage.setItem(CREATE_PREFS_KEY, JSON.stringify(Object.assign({}, loadCreatePrefs(), patch || {}))); } catch (e) {}
  }
  /* 闲管家字符计数：1 个中文/全角按 2 字符，其它按 1 字符 */
  function weightedLen(s) {
    s = String(s == null ? '' : s);
    let n = 0;
    for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) > 127 ? 2 : 1;
    return n;
  }
  function optionsHtml(list, cur) {
    return list.map(function (it) {
      return '<option value="' + U.esc(it[0]) + '"' + (String(it[0]) === String(cur) ? ' selected' : '') + '>' + U.esc(it[1]) + '</option>';
    }).join('');
  }
  function pickListValue(list, val, fallback) {
    return list.some(function (it) { return String(it[0]) === String(val); }) ? val : fallback;
  }

  /* ===== 新建商品：全局类目缓存（不传行业参数 = 该商品类型下全部行业的类目） ===== */
  const ALL_CATS_CACHE = {};
  const ALL_CATS_RETRY_MS = 12000;
  function ensureAllCats(itemBiz) {
    const k = String(itemBiz);
    const cached = ALL_CATS_CACHE[k];
    if (cached && cached.state === 'ready' && cached.items && cached.items.length) {
      return Promise.resolve(cached.list || []);
    }
    if (cached && cached.state === 'loading' && cached.promise) return cached.promise;
    const rec = { state: 'loading', list: [], items: [], err: '', promise: null, failedAt: 0 };
    ALL_CATS_CACHE[k] = rec;
    rec.promise = Api.read('/api/open/product/category/list', { item_biz_type: Number(itemBiz) }, { timeout: 40000 }).then(function (data) {
      const list = (data && data.list) || [];
      rec.list = list;
      rec.items = list.map(function (c) {
        const name = String(c.channel_cat_name != null ? c.channel_cat_name : '');
        const cid = String(c.channel_cat_id != null ? c.channel_cat_id : '');
        const spName = String(c.sp_biz_name != null ? c.sp_biz_name : '');
        return { c: c, name: name, id: cid, sp: Number(c.sp_biz_type), spName: spName, hay: (name + ' ' + cid + ' ' + spName).toLowerCase() };
      });
      rec.state = 'ready';
      return list;
    }, function (e) {
      rec.state = 'error';
      rec.err = (e && e.message) || '网络错误';
      rec.failedAt = Date.now();
      throw e;
    });
    rec.promise.catch(function () {});
    return rec.promise;
  }

  const state = {
    root: null,
    mounted: false,
    page: 1,
    pageSize: 10,
    statusFilter: 'all',
    keyword: '',
    items: [],
    count: 0,
    ts: 0,
    loading: false,
    loaded: false,
    error: '',
    syncError: '',
    reqSeq: 0,
    expandedSkuId: null,
    skuErr: {},
    skuFetching: {},
    detailMemo: {},
    thumbQueue: [],
    thumbActive: 0,
    thumbTried: {},
    observer: null,
    pins: loadPins()
  };
  const detailInflight = {};

  /* ================= 置顶 ================= */
  function loadPins() {
    try {
      const arr = JSON.parse(localStorage.getItem(PIN_KEY) || '[]');
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch (e) { return []; }
  }
  function savePins() {
    try { localStorage.setItem(PIN_KEY, JSON.stringify(state.pins)); } catch (e) {}
  }
  function pinIndex(id) { return state.pins.indexOf(String(id)); }

  /* ================= 详情缓存 ================= */
  function detailEntry(id) {
    id = String(id);
    const m = state.detailMemo[id];
    if (m && Date.now() - m.ts < DETAIL_TTL) return m;
    const c = U.Cache.get('detail:' + id);
    if (c && c.data && Date.now() - c.ts < DETAIL_TTL) {
      state.detailMemo[id] = { d: c.data, ts: c.ts };
      return state.detailMemo[id];
    }
    return null;
  }
  function getCachedDetail(id) {
    const e = detailEntry(id);
    return e ? e.d : null;
  }
  function putDetail(id, d) {
    id = String(id);
    const entry = { d: d, ts: Date.now() };
    state.detailMemo[id] = entry;
    U.Cache.set('detail:' + id, d, entry.ts);
  }
  function dropDetail(id) {
    id = String(id);
    delete state.detailMemo[id];
    U.Cache.del('detail:' + id);
  }
  function fetchDetailFresh(id) {
    id = String(id);
    if (detailInflight[id]) return detailInflight[id];
    const p = Api.read('/api/open/product/detail', { product_id: Number(id) }, {})
      .then(d => { if (d) putDetail(id, d); return d; })
      .finally(() => { if (detailInflight[id] === p) delete detailInflight[id]; });
    detailInflight[id] = p;
    return p;
  }
  function ensureDetail(id) {
    const cached = getCachedDetail(id);
    if (cached) return Promise.resolve(cached);
    return fetchDetailFresh(id);
  }
  function detailImages(d) {
    if (!d) return [];
    const ps = (d.publish_shop && d.publish_shop[0]) || {};
    if (ps.images && ps.images.length) return ps.images;
    if (d.images && d.images.length) return d.images;
    if (d.image) return [d.image];
    return [];
  }
  function detailContent(d) {
    if (!d) return '';
    const ps = (d.publish_shop && d.publish_shop[0]) || {};
    return d.content || ps.content || '';
  }

  /* ================= 排序 / 筛选 ================= */
  function matchStatus(p) {
    const s = p.product_status;
    switch (state.statusFilter) {
      case 'on': return s === 22;
      case 'off': return s === 31 || s === 33 || s === 36;
      case 'pending': return s === 21;
      case 'sold': return s === 23;
      default: return true;
    }
  }
  function visibleItems() {
    const kw = state.keyword.trim().toLowerCase();
    const list = state.items.filter(p => {
      if (!matchStatus(p)) return false;
      if (!kw) return true;
      return (String(p.title || '') + ' ' + p.product_id).toLowerCase().indexOf(kw) !== -1;
    });
    return list.slice().sort(function (a, b) {
      const ai = pinIndex(a.product_id), bi = pinIndex(b.product_id);
      if (ai !== -1 || bi !== -1) {
        if (ai !== -1 && bi !== -1) return ai - bi;
        return ai !== -1 ? -1 : 1;
      }
      const aw = a.product_status === 22 ? 0 : 1;
      const bw = b.product_status === 22 ? 0 : 1;
      return aw - bw;
    });
  }

  /* ================= 加载 ================= */
  async function load(opts) {
    opts = opts || {};
    const cfg = Config.get();
    const pageSize = Number(cfg.productPageSize) || 10;
    let page = opts.page || state.page;
    if (pageSize !== state.pageSize && !opts.page) page = 1;
    state.pageSize = pageSize;
    state.page = page;
    const force = !!opts.force;
    const ttl = (Number(cfg.cacheTtlMin) || 5) * 60 * 1000;
    const key = 'list:products:' + page + ':' + pageSize;
    const seq = ++state.reqSeq;

    if (!force) {
      const cached = U.Cache.get(key);
      if (cached && cached.data) {
        applyList(cached.data, false);
        if (Date.now() - cached.ts < ttl) return;
        // 已过期：先用旧数据渲染，再静默同步
        syncInBackground(key, page, pageSize, seq);
        return;
      }
    }

    state.loading = true;
    state.error = '';
    state.syncError = '';
    renderList();

    try {
      const data = await Api.read('/api/open/product/list', { page: page, page_size: pageSize }, { force: force });
      if (seq !== state.reqSeq || !state.mounted) return;
      U.Cache.set(key, data);
      state.loading = false;
      applyList(data, true);
    } catch (e) {
      if (seq !== state.reqSeq || !state.mounted) return;
      state.loading = false;
      state.error = Api.message(e);
      renderList();
    }
  }

  function syncInBackground(key, page, pageSize, seq) {
    Api.read('/api/open/product/list', { page: page, page_size: pageSize }, {})
      .then(data => {
        if (seq !== state.reqSeq || !state.mounted) return;
        U.Cache.set(key, data);
        state.syncError = '';
        state.error = '';
        applyList(data, true);
      })
      .catch(e => {
        if (seq !== state.reqSeq || !state.mounted) return;
        state.syncError = Api.message(e);
        updateToolbar();
      });
  }

  function applyList(data, fromNetwork) {
    state.items = (data && Array.isArray(data.list)) ? data.list : [];
    state.count = (data && typeof data.count === 'number') ? data.count : state.items.length;
    state.ts = Date.now();
    state.loaded = true;
    state.error = '';
    if (!fromNetwork) state.loading = false;
    if (state.expandedSkuId && !state.items.some(p => String(p.product_id) === state.expandedSkuId)) {
      state.expandedSkuId = null;
    }
    renderList();
  }

  /* ================= 外壳 ================= */
  function shellHtml() {
    return '' +
      '<div class="toolbar">' +
        '<div class="toolbar-left">' +
          '<div class="chips" id="pChips">' +
            '<button type="button" class="chip is-active" data-filter="all">全部</button>' +
            '<button type="button" class="chip" data-filter="on">已上架</button>' +
            '<button type="button" class="chip" data-filter="off">已下架</button>' +
            '<button type="button" class="chip" data-filter="pending">待发布</button>' +
            '<button type="button" class="chip" data-filter="sold">已售出</button>' +
          '</div>' +
          '<div class="search-box">' + U.icon('search') +
            '<input class="input" id="pSearch" type="search" placeholder="筛选本页：标题 / 商品 ID" autocomplete="off" aria-label="筛选当前页商品">' +
          '</div>' +
        '</div>' +
        '<div class="toolbar-right">' +
          '<span class="toolbar-note" id="pNote"></span>' +
          '<button type="button" class="btn btn-primary btn-sm" data-act="create" title="新建商品（支持多规格）">' + U.icon('plus') + '新建商品</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-act="refresh" title="强制回源刷新">' + U.icon('refresh') + '刷新</button>' +
        '</div>' +
      '</div>' +
      '<div id="pListArea"></div>';
  }

  function updateToolbar() {
    if (!state.root) return;
    const note = state.root.querySelector('#pNote');
    if (note) {
      const visible = visibleItems().length;
      const filtered = state.statusFilter !== 'all' || state.keyword.trim() !== '';
      if (state.loading && !state.items.length) note.innerHTML = '';
      else if (state.loading) note.innerHTML = '<span class="spinner" style="width:11px;height:11px;border-width:2px;margin-right:4px"></span>正在同步最新数据…';
      else if (state.error && state.items.length) note.innerHTML = '<span style="color:var(--red)">同步失败：' + U.esc(state.error) + '</span>';
      else if (state.syncError) note.innerHTML = '<span style="color:#b45309">后台同步失败：' + U.esc(state.syncError) + '</span>';
      else if (filtered) note.innerHTML = '本页筛选：<b>' + visible + '</b> / ' + state.items.length + ' 条';
      else note.innerHTML = '共 <b>' + state.count + '</b> 个商品' + (state.ts ? ' · ' + U.time(Math.floor(state.ts / 1000)) : '');
    }
    const chips = state.root.querySelector('#pChips');
    if (chips) U.$$('.chip', chips).forEach(c => c.classList.toggle('is-active', c.dataset.filter === state.statusFilter));
    const refreshBtn = state.root.querySelector('.toolbar [data-act="refresh"]');
    if (refreshBtn) refreshBtn.classList.toggle('is-loading', state.loading);
  }

  /* ================= 列表渲染 ================= */
  function rowHtml(p) {
    const id = String(p.product_id);
    const pinned = pinIndex(id) !== -1;
    const status = p.product_status;
    const tone = L.productTone(status);
    const d = getCachedDetail(id);
    const imgUrl = d ? U.imgUrl(detailImages(d)[0] || '') : '';
    const tried = state.thumbTried[id];
    const showLoading = !d && !tried && Config.get().autoThumb !== false;
    const letter = U.esc(String(p.title || '商').trim().charAt(0) || '商');
    const zeroStock = Number(p.stock) <= 0;
    const up = status === 22;
    const offGroup = [21, 31, 33, 36, 23].indexOf(status) !== -1;

    return '' +
      '<article class="p-row" data-id="' + U.esc(id) + '">' +
        '<button type="button" class="p-thumb' + (imgUrl ? ' has-img' : '') + (showLoading ? ' is-loading' : '') + '" data-id="' + U.esc(id) + '" data-act="view" aria-label="查看商品 ' + U.esc(p.title || '') + '">' +
          '<span class="thumb-letter">' + letter + '</span>' +
          (imgUrl ? '<img src="' + U.esc(imgUrl) + '" alt="" loading="lazy" decoding="async" onerror="this.onerror=null;this.parentNode.classList.remove(\'has-img\')">' : '') +
        '</button>' +
        '<div class="p-main">' +
          '<div class="p-title-row">' +
            '<h3 class="p-title">' + U.esc(p.title || '（无标题）') + '</h3>' +
            '<button type="button" class="p-pin' + (pinned ? ' is-pinned' : '') + '" data-act="pin" data-id="' + U.esc(id) + '" title="' + (pinned ? '取消置顶' : '置顶该商品') + '" aria-label="' + (pinned ? '取消置顶' : '置顶该商品') + '" aria-pressed="' + (pinned ? 'true' : 'false') + '">' + U.icon('star') + '</button>' +
          '</div>' +
          '<div class="p-meta">' +
            '<span class="mono">ID ' + U.esc(id) + '</span>' +
            '<span>已售 ' + U.esc(p.sold != null ? p.sold : 0) + '</span>' +
            '<span>更新 ' + U.timeShort(p.update_time || p.online_time || p.create_time) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="p-status">' + UI.badge(L.productText(status), tone) + '</div>' +
        '<div class="p-foot">' +
          '<div class="p-price"><b>' + U.yuan(p.price) + '</b><span>售价</span></div>' +
          '<div class="p-stock"><b class="' + (zeroStock ? 'is-zero' : '') + '">' + U.esc(p.stock != null ? p.stock : '-') + '</b><span>库存</span></div>' +
          '<div class="p-actions">' +
            '<button type="button" class="btn btn-soft btn-sm" data-act="view" data-id="' + U.esc(id) + '">' + U.icon('eye') + '查看</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-act="sku" data-id="' + U.esc(id) + '">' + (state.expandedSkuId === id ? '收起规格' : '规格') + '</button>' +
            (up
              ? '<button type="button" class="btn btn-danger-soft btn-sm" data-act="shelf" data-up="0" data-id="' + U.esc(id) + '">下架</button>'
              : (offGroup ? '<button type="button" class="btn btn-green-soft btn-sm" data-act="shelf" data-up="1" data-id="' + U.esc(id) + '">上架</button>' : '')) +
          '</div>' +
        '</div>' +
      '</article>';
  }

  function skuPanelHtml(id) {
    id = String(id);
    const err = state.skuErr[id];
    const d = getCachedDetail(id);
    const head = '<div class="sku-panel-head"><h4>' + U.icon('layers') + '规格列表</h4><button type="button" class="btn btn-ghost btn-sm" data-act="sku-close">收起</button></div>';
    if (err) {
      return '<section class="sku-panel" data-sku-panel="' + U.esc(id) + '">' + head +
        UI.errorBox(err, 'data-act="sku-retry" data-id="' + U.esc(id) + '"') + '</section>';
    }
    if (!d) {
      return '<section class="sku-panel" data-sku-panel="' + U.esc(id) + '">' + head +
        '<div class="sku-panel-empty"><span class="spinner"></span>正在读取规格信息…</div></section>';
    }
    const skus = d.sku_items || [];
    if (!skus.length) {
      return '<section class="sku-panel" data-sku-panel="' + U.esc(id) + '">' + head +
        '<div class="sku-panel-empty">该商品暂无多规格数据（单规格商品）</div></section>';
    }
    let rows = '';
    skus.forEach((s, i) => {
      rows += '<div class="sku-edit-row" data-sku-id="' + U.esc(s.sku_id) + '" data-idx="' + i + '">' +
        '<span class="sku-text">' + U.esc(s.sku_text || '默认规格') + '</span>' +
        '<input class="input" type="number" step="0.01" min="0" inputmode="decimal" data-sku-price="' + i + '" value="' + (Number(s.price) / 100).toFixed(2) + '" aria-label="规格价格（元）">' +
        '<input class="input" type="number" step="1" min="0" inputmode="numeric" data-sku-stock="' + i + '" value="' + U.esc(s.stock != null ? s.stock : 0) + '" aria-label="规格库存">' +
      '</div>';
    });
    return '<section class="sku-panel" data-sku-panel="' + U.esc(id) + '">' +
      '<div class="sku-panel-head"><h4>' + U.icon('layers') + '规格列表 <span class="hint">共 ' + skus.length + ' 个</span></h4><button type="button" class="btn btn-ghost btn-sm" data-act="sku-close">收起</button></div>' +
      '<div class="sku-edit-head"><span>规格名称</span><span>价格（元）</span><span>库存</span></div>' +
      rows +
      '<div class="sku-panel-foot">' +
        '<button type="button" class="btn btn-ghost btn-sm" data-act="sku-close">取消</button>' +
        '<button type="button" class="btn btn-primary btn-sm" data-act="sku-save" data-id="' + U.esc(id) + '">' + U.icon('check') + '保存规格</button>' +
      '</div>' +
    '</section>';
  }

  function renderList() {
    if (!state.root) return;
    const area = state.root.querySelector('#pListArea');
    if (!area) return;
    updateToolbar();

    if (state.loading && !state.items.length) {
      area.innerHTML = UI.Skeleton.rows(6);
      return;
    }
    if (state.error && !state.items.length) {
      area.innerHTML = UI.errorBox(state.error, 'data-act="retry"');
      return;
    }

    const visible = visibleItems();
    if (!visible.length) {
      const filtered = state.statusFilter !== 'all' || state.keyword.trim() !== '';
      area.innerHTML = state.items.length
        ? UI.empty('search', '当前页没有符合条件的商品', '状态筛选和关键词只作用于当前页，可以翻页或刷新后再试', '<button type="button" class="btn btn-ghost btn-sm" data-act="clear-filter">清空筛选</button>')
        : UI.empty('box2', '还没有商品数据', '店铺里发布商品后会显示在这里', '<button type="button" class="btn btn-primary btn-sm" data-act="refresh">' + U.icon('refresh') + '刷新看看</button>');
      return;
    }

    let html = '';
    visible.forEach(p => {
      const id = String(p.product_id);
      html += rowHtml(p);
      if (state.expandedSkuId === id) html += skuPanelHtml(id);
    });

    const totalPages = Math.max(1, Math.ceil((state.count || 0) / state.pageSize));
    area.innerHTML = '<div class="list" id="pList">' + html + '</div>' +
      UI.Pager.html({ page: state.page, totalPages: totalPages, total: state.count, unit: '个商品' });

    observeThumbs();
    if (state.expandedSkuId) ensureSkuData(state.expandedSkuId);
  }

  /* ================= 缩略图懒加载 ================= */
  function observeThumbs() {
    if (!state.root) return;
    const els = U.$$('.p-thumb.is-loading', state.root);
    if (!els.length) return;
    if (state.observer) {
      els.forEach(el => state.observer.observe(el));
    } else {
      els.forEach(el => enqueueThumb(el.dataset.id));
    }
  }

  function enqueueThumb(id) {
    id = String(id);
    if (!Config.get().autoThumb) return;
    if (getCachedDetail(id)) { applyThumb(id); return; }
    if (state.thumbTried[id]) return;
    state.thumbTried[id] = 'queued';
    state.thumbQueue.push(id);
    pumpThumbs();
  }

  function pumpThumbs() {
    while (state.thumbActive < THUMB_CONCURRENCY && state.thumbQueue.length) {
      const id = state.thumbQueue.shift();
      if (getCachedDetail(id)) { applyThumb(id); continue; }
      state.thumbActive++;
      ensureDetail(id).then(() => {
        state.thumbTried[id] = 'ok';
        if (state.mounted) applyThumb(id);
      }).catch(() => {
        state.thumbTried[id] = 'fail';
        if (!state.mounted) return;
        const btn = state.root && state.root.querySelector('.p-thumb[data-id="' + cssEscape(id) + '"]');
        if (btn) btn.classList.remove('is-loading');
      }).finally(() => {
        state.thumbActive = Math.max(0, state.thumbActive - 1);
        if (state.mounted) pumpThumbs();
      });
    }
  }

  function applyThumb(id) {
    if (!state.root) return;
    const btn = state.root.querySelector('.p-thumb[data-id="' + cssEscape(id) + '"]');
    if (!btn) return;
    btn.classList.remove('is-loading');
    const d = getCachedDetail(id);
    const url = d ? U.imgUrl(detailImages(d)[0] || '') : '';
    if (!url) return;
    if (btn.querySelector('img')) { btn.classList.add('has-img'); return; }
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.onerror = function () { img.onerror = null; btn.classList.remove('has-img'); };
    img.src = url;
    btn.insertBefore(img, btn.firstChild);
    btn.classList.add('has-img');
  }

  function cssEscape(s) {
    return String(s).replace(/["\\]/g, '\\$&');
  }

  /* ================= SKU 面板 ================= */
  function ensureSkuData(id) {
    id = String(id);
    if (getCachedDetail(id) || state.skuFetching[id] || state.skuErr[id]) return;
    state.skuFetching[id] = true;
    ensureDetail(id).then(() => {
      delete state.skuFetching[id];
      if (state.mounted && state.expandedSkuId === id) renderList();
    }).catch(e => {
      delete state.skuFetching[id];
      state.skuErr[id] = Api.message(e);
      if (state.mounted && state.expandedSkuId === id) renderList();
    });
  }

  function toggleSku(id) {
    id = String(id);
    if (state.expandedSkuId === id) {
      state.expandedSkuId = null;
    } else {
      state.expandedSkuId = id;
      delete state.skuErr[id];
    }
    renderList();
  }

  async function saveSku(id, btn) {
    id = String(id);
    const panel = state.root.querySelector('.sku-panel[data-sku-panel="' + cssEscape(id) + '"]');
    const d = getCachedDetail(id);
    const product = state.items.find(p => String(p.product_id) === id);
    if (!panel || !d || !product) { Toast.error('规格数据已失效，请收起后重试'); return; }
    const skus = d.sku_items || [];
    const rows = U.$$('.sku-edit-row', panel);
    if (rows.length !== skus.length) { Toast.error('规格行数异常，请收起后重试'); return; }

    const newSkuItems = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const origin = skus[i];
      const priceStr = row.querySelector('[data-sku-price]').value.trim();
      const stockStr = row.querySelector('[data-sku-stock]').value.trim();
      const priceNum = parseFloat(priceStr);
      const stockNum = parseInt(stockStr, 10);
      if (priceStr === '' || !isFinite(priceNum) || priceNum < 0) {
        Toast.error('第 ' + (i + 1) + ' 个规格的价格填写有误');
        row.querySelector('[data-sku-price]').focus();
        return;
      }
      if (stockStr === '' || !isFinite(stockNum) || stockNum < 0) {
        Toast.error('第 ' + (i + 1) + ' 个规格的库存填写有误');
        row.querySelector('[data-sku-stock]').focus();
        return;
      }
      newSkuItems.push({
        sku_id: Number(origin.sku_id),
        sku_text: String(origin.sku_text || ''),
        price: Math.round(priceNum * 100),
        stock: stockNum,
        outer_id: String(origin.outer_id || '')
      });
    }

    const storeName = String(Config.get().storeName || '').trim();
    if (!storeName) { Toast.error('请先在「系统设置」中填写店铺名称'); return; }
    const ps = (d.publish_shop && d.publish_shop[0]) || {};
    const title = product.title || d.title || ps.title || '';
    const content = d.content || ps.content || '';
    let images = detailImages(d);
    if (!title) { Toast.error('商品标题为空，请先打开「查看」刷新详情'); return; }
    if (!content) { Toast.error('商品描述为空，请先打开「查看」刷新详情'); return; }
    if (!images.length) { Toast.error('商品图片为空，请先打开「查看」刷新详情'); return; }

    const productPrice = product.price != null ? Number(product.price) : (d.price != null ? Number(d.price) : newSkuItems[0].price);
    const productStock = product.stock != null ? Number(product.stock) : (d.stock != null ? Number(d.stock) : newSkuItems.reduce((s, x) => s + x.stock, 0));

    const payload = {
      product_id: Number(id),
      price: productPrice,
      stock: productStock,
      publish_shop: [{ user_name: storeName, title: title, content: content, images: images }],
      sku_items: newSkuItems
    };

    const restore = UI.btnLoading(btn, '保存中…');
    try {
      await Api.write('/api/open/product/edit', payload);
      const merged = Object.assign({}, d, { sku_items: newSkuItems, price: productPrice, stock: productStock });
      putDetail(id, merged);
      state.expandedSkuId = null;
      Toast.success('规格已保存');
      U.Cache.delPrefix('list:products:');
      await load({ page: state.page, force: true });
    } catch (e) {
      Toast.error('保存规格失败：' + Api.message(e));
      restore();
    }
  }

  /* ================= 上下架 / 置顶 ================= */
  async function setShelf(id, up, btn) {
    id = String(id);
    const product = state.items.find(p => String(p.product_id) === id) || {};
    const title = product.title || ('商品 ' + id);
    const storeName = String(Config.get().storeName || '').trim();
    if (up && !storeName) { Toast.error('请先在「系统设置」中填写店铺名称'); return; }
    const ok = await Confirm.ask({
      title: up ? '确认上架' : '确认下架',
      message: up
        ? '确定将「' + title + '」重新上架？\n使用店铺：' + storeName
        : '确定将「' + title + '」下架？\n下架后买家将无法看到该商品。',
      confirmText: up ? '上架' : '下架',
      danger: !up
    });
    if (!ok) return;
    const restore = UI.btnLoading(btn, up ? '上架中…' : '下架中…');
    try {
      if (up) await Api.write('/api/open/product/publish', { product_id: Number(id), user_name: [storeName] });
      else await Api.write('/api/open/product/downShelf', { product_id: Number(id) });
      Toast.success(up ? '上架指令已发送' : '下架指令已发送');
      dropDetail(id);
      U.Cache.delPrefix('list:products:');
      await load({ page: state.page, force: true });
    } catch (e) {
      Toast.error((up ? '上架失败：' : '下架失败：') + Api.message(e));
      restore();
    }
  }

  function togglePin(id) {
    id = String(id);
    const i = state.pins.indexOf(id);
    if (i !== -1) state.pins.splice(i, 1);
    else state.pins.unshift(id);
    savePins();
    renderList();
  }

  /* ================= 图片灯箱 ================= */
  function openLightbox(urls, index) {
    if (!urls || !urls.length) return;
    let idx = Math.max(0, Math.min(urls.length - 1, index || 0));
    const el = document.createElement('div');
    el.className = 'lightbox';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', '图片预览');
    const render = function () {
      el.innerHTML = '<button type="button" class="icon-btn lightbox-close" aria-label="关闭">' + U.icon('x') + '</button>' +
        (urls.length > 1 ? '<button type="button" class="lightbox-nav prev" aria-label="上一张">' + U.icon('chevL') + '</button><button type="button" class="lightbox-nav next" aria-label="下一张">' + U.icon('chevR') + '</button>' : '') +
        '<img src="' + U.esc(U.imgUrl(urls[idx])) + '" alt="">' +
        '<div class="lightbox-count">' + (idx + 1) + ' / ' + urls.length + '</div>';
    };
    const onKey = function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    };
    const close = function () {
      document.removeEventListener('keydown', onKey, true);
      if (el.parentNode) el.parentNode.removeChild(el);
    };
    const go = function (d) {
      idx = (idx + d + urls.length) % urls.length;
      render();
    };
    el.addEventListener('click', function (e) {
      if (e.target.closest('.lightbox-close')) { close(); return; }
      if (e.target.closest('.lightbox-nav.prev')) { go(-1); return; }
      if (e.target.closest('.lightbox-nav.next')) { go(1); return; }
      if (e.target === el) close();
    });
    render();
    document.body.appendChild(el);
    document.addEventListener('keydown', onKey, true);
  }

  /* ================= 图片网格（编辑商品 / 新建商品共用） ================= */
  function imgTilesHtml(images, jobs) {
    let html = '';
    images.forEach(function (u, i) {
      html += '<div class="img-edit-item' + (i === 0 ? ' is-cover' : '') + '">' +
        '<img src="' + U.esc(U.imgUrl(u)) + '" loading="lazy" decoding="async" alt="" onerror="this.onerror=null;this.style.opacity=.25">' +
        (i === 0 ? '<span class="img-cover-tag">封面</span>' : '<span class="img-idx-tag">' + (i + 1) + '</span>') +
        '<button type="button" class="img-del" data-del-img="' + i + '" aria-label="删除第 ' + (i + 1) + ' 张图片">' + U.icon('x') + '</button>' +
        '<div class="img-moves">' +
          (i > 0 ? '<button type="button" class="img-move" data-move-img="' + i + '" data-dir="-1" aria-label="前移一张">' + U.icon('chevL') + '</button>' : '<span></span>') +
          (i < images.length - 1 ? '<button type="button" class="img-move" data-move-img="' + i + '" data-dir="1" aria-label="后移一张">' + U.icon('chevR') + '</button>' : '<span></span>') +
        '</div>' +
      '</div>';
    });
    (jobs || []).forEach(function (j) {
      html += '<div class="img-edit-item is-uploading" title="' + U.esc(j.name || '') + '">' +
        (j.preview ? '<img src="' + U.esc(j.preview) + '" alt="">' : '') +
        '<div class="img-up-mask"><span class="spinner"></span><span>上传中</span></div>' +
      '</div>';
    });
    return html;
  }
  function imgAddTileHtml() {
    return '<button type="button" class="img-add-tile" data-act="img-pick" aria-label="上传图片">' + U.icon('plus') + '<span>上传图片</span></button>';
  }
  function imgCountText(images, jobs) {
    return (jobs && jobs.length)
      ? (images.length + ' / ' + MAX_IMAGES + ' · 上传中 ' + jobs.length)
      : (images.length + ' / ' + MAX_IMAGES);
  }

  /* 压缩：最长边 1600px、转 JPEG、超过 1.2MB 逐级降质量 */
  function compressImage(file) {
    return loadBitmap(file).then(function (src) {
      const w0 = src.width || src.naturalWidth || 0;
      const h0 = src.height || src.naturalHeight || 0;
      if (!w0 || !h0) throw new Error('无法读取图片尺寸');
      const MAX_SIDE = 1600;
      const scale = Math.min(1, MAX_SIDE / Math.max(w0, h0));
      const cw = Math.max(1, Math.round(w0 * scale));
      const ch = Math.max(1, Math.round(h0 * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw; canvas.height = ch;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('当前环境不支持图片处理');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, cw, ch);
      if (src.close) { try { src.close(); } catch (e) {} }
      const toBlob = function (q) {
        return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', q); });
      };
      return toBlob(0.86).then(function (blob) {
        if (!blob) throw new Error('图片压缩失败');
        return (function shrink(b, q) {
          if (!b || b.size <= 1.2 * 1024 * 1024 || q <= 0.6) return Promise.resolve(b);
          return toBlob(Math.round((q - 0.1) * 100) / 100).then(function (nb) { return shrink(nb || b, q - 0.1); });
        })(blob, 0.86);
      });
    });
  }

  function loadBitmap(file) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file).catch(function () { return loadImageEl(file); });
    }
    return loadImageEl(file);
  }

  function loadImageEl(file) {
    return new Promise(function (resolve, reject) {
      let url = '';
      try { url = URL.createObjectURL(file); } catch (e) { reject(new Error('无法读取该文件')); return; }
      const img = new Image();
      img.onload = function () {
        try { URL.revokeObjectURL(url); } catch (e) {}
        resolve(img);
      };
      img.onerror = function () {
        try { URL.revokeObjectURL(url); } catch (e) {}
        reject(new Error('无法识别该图片格式（HEIC 等请转成 JPG 或截图后再上传）'));
      };
      img.src = url;
    });
  }

  function uploadBlob(blob) {
    const cfg = Config.get();
    const base = String(cfg.workerUrl || '').trim().replace(/\/+$/, '');
    const headers = { 'Content-Type': blob.type || 'image/jpeg' };
    const token = String(cfg.accessToken || '').trim();
    if (token) headers['X-Access-Token'] = token;
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 30000);
    return fetch(base + '/api/upload', { method: 'POST', headers: headers, body: blob, cache: 'no-store', signal: ctrl.signal })
      .then(function (resp) {
        return resp.text().then(function (text) {
          clearTimeout(timer);
          let j = null;
          try { j = JSON.parse(text); } catch (e) {}
          if (!j || typeof j !== 'object') throw new Error('上传服务返回异常（HTTP ' + resp.status + '），请确认已部署 /api/upload');
          if (j.code !== 0) throw new Error(j.msg || ('上传失败（code ' + j.code + '）'));
          if (!j.data || !j.data.url) throw new Error('上传服务未返回图片地址');
          return j.data.url;
        });
      })
      .catch(function (err) {
        clearTimeout(timer);
        if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) throw new Error('上传超时，请检查网络后重试');
        if (err && err.message) throw err;
        throw new Error('无法连接上传服务');
      });
  }

  /* ================= 详情 / 编辑抽屉 ================= */
  function openProduct(id) {
    id = String(id);
    const productRef = () => state.items.find(p => String(p.product_id) === id) || {};
    let detail = getCachedDetail(id);
    let mode = 'view';
    let dirty = false;
    let saving = false;
    let forceClose = false;
    let editImages = [];
    let uploadJobs = [];     // 上传中的占位：{ id, name, preview }
    let uploadSeq = 0;
    let uploading = 0;
    let alive = true;

    const drawer = Modal.open({
      variant: 'drawer',
      title: '商品详情',
      subtitle: 'ID ' + id,
      body: '<div class="sk-list"><div class="sk sk-line" style="width:60%;height:14px"></div><div class="sk-lines" style="margin-top:10px"><div class="sk sk-line" style="width:100%"></div><div class="sk sk-line" style="width:86%"></div><div class="sk sk-line" style="width:70%"></div></div></div>',
      footer: '<button type="button" class="btn btn-ghost" data-act="close">关闭</button>',
      onClose: function () {
        alive = false;
        uploadJobs.forEach(function (j) { if (j.preview) { try { URL.revokeObjectURL(j.preview); } catch (e) {} } });
        uploadJobs = [];
      },
      onBeforeClose: function () {
        if (forceClose) return true;
        if (mode === 'edit' && dirty && !saving) {
          Confirm.ask({
            title: '放弃未保存的修改？',
            message: '当前编辑内容还没有保存，关闭后将丢失。',
            confirmText: '放弃并关闭',
            cancelText: '继续编辑',
            danger: true
          }).then(ok => {
            if (ok) { forceClose = true; drawer.close('discard'); }
          });
          return false;
        }
        return true;
      }
    });

    /* -------- 事件委托 -------- */
    drawer.body.addEventListener('click', function (e) {
      if (mode === 'view') {
        const cell = e.target.closest('[data-img-index]');
        if (cell && detail) {
          openLightbox(detailImages(detail), Number(cell.dataset.imgIndex) || 0);
        }
        return;
      }
      /* —— 编辑模式：图片管理 —— */
      if (e.target.closest('[data-act="img-pick"]')) { triggerFilePick(); return; }
      const del = e.target.closest('[data-del-img]');
      if (del) {
        const i = Number(del.dataset.delImg);
        if (i >= 0 && i < editImages.length) {
          editImages.splice(i, 1);
          dirty = true;
          renderEditPreview();
        }
        return;
      }
      const mv = e.target.closest('[data-move-img]');
      if (mv) {
        const i = Number(mv.dataset.moveImg);
        const dir = Number(mv.dataset.dir) || 1;
        const j = i + dir;
        if (i >= 0 && j >= 0 && i < editImages.length && j < editImages.length) {
          const t = editImages[i]; editImages[i] = editImages[j]; editImages[j] = t;
          dirty = true;
          renderEditPreview();
        }
        return;
      }
      const thumb = e.target.closest('.img-edit-item:not(.is-uploading) img');
      if (thumb && editImages.length) {
        const cell = thumb.closest('.img-edit-item');
        const cells = U.$$('.img-edit-item:not(.is-uploading)', drawer.body.querySelector('#pePreview'));
        const idx = cells.indexOf(cell);
        if (idx >= 0) openLightbox(editImages, idx);
        return;
      }
      if (e.target.closest('[data-act="img-link-toggle"]')) {
        const row = drawer.body.querySelector('#peLinkRow');
        if (row) {
          row.hidden = !row.hidden;
          if (!row.hidden) { const inp = row.querySelector('#peImgUrl'); if (inp) inp.focus(); }
        }
        return;
      }
      if (e.target.closest('[data-act="img-link-add"]')) { addImageByUrl(); return; }
    });
    drawer.body.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'peFile') {
        const files = Array.prototype.slice.call(e.target.files || []);
        e.target.value = '';
        if (files.length) handlePickedFiles(files);
      }
    });
    drawer.body.addEventListener('keydown', function (e) {
      if (e.target && e.target.id === 'peImgUrl' && e.key === 'Enter') {
        e.preventDefault();
        addImageByUrl();
      }
    });
    drawer.foot.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'close') drawer.requestClose('btn');
      else if (act === 'edit') enterEdit();
      else if (act === 'cancel-edit') drawer.requestClose('cancel-edit');
      else if (act === 'save') saveEdit(btn);
      else if (act === 'stock-edit') openStockEdit();
      else if (act === 'delete-product') deleteProduct(btn);
    });
    drawer.body.addEventListener('input', function (e) {
      if (mode !== 'edit') return;
      dirty = true;
    });

    /* -------- 首次加载详情 -------- */
    if (detail) {
      renderView();
      maybeRevalidate();
    } else {
      ensureDetail(id).then(d => {
        if (!alive) return;
        detail = d;
        renderView();
      }).catch(e => {
        if (!alive) return;
        drawer.setBody(UI.errorBox(Api.message(e), 'data-act="drawer-retry"'));
        drawer.setFooter('<button type="button" class="btn btn-ghost" data-act="close">关闭</button>');
        const retry = drawer.body.querySelector('[data-act="drawer-retry"]');
        if (retry) retry.addEventListener('click', () => {
          drawer.setBody('<div class="boot-loading"><span class="spinner"></span><span>重新加载详情…</span></div>');
          ensureDetail(id).then(d2 => { if (!alive) return; detail = d2; dirty = false; renderView(); })
            .catch(e2 => { if (alive) drawer.setBody(UI.errorBox(Api.message(e2))); });
        });
        bindCloseFallback();
      });
    }

    function bindCloseFallback() {
      U.$$('[data-act="close"]', drawer.foot).forEach(b => {
        if (!b.dataset.bound) { b.dataset.bound = '1'; b.addEventListener('click', () => drawer.requestClose('btn')); }
      });
    }

    function maybeRevalidate() {
      const entry = detailEntry(id);
      if (entry && Date.now() - entry.ts > 30000) {
        fetchDetailFresh(id).then(fresh => {
          if (!alive || mode !== 'view' || dirty) return;
          if (fresh) { detail = fresh; renderView(); }
        }).catch(() => {});
      }
    }

    /* -------- 查看模式 -------- */
    function renderView() {
      mode = 'view';
      const d = detail || {};
      const product = productRef();
      const ps = (d.publish_shop && d.publish_shop[0]) || {};
      const title = product.title || d.title || ps.title || '未命名商品';
      const price = d.price != null ? d.price : product.price;
      const stock = d.stock != null ? d.stock : product.stock;
      const sold = d.sold != null ? d.sold : product.sold;
      const status = d.product_status != null ? d.product_status : product.product_status;
      const content = detailContent(d);
      const images = detailImages(d);
      const skus = d.sku_items || [];
      const specText = d.spec_type != null ? (Number(d.spec_type) === 2 ? '多规格' : '单规格（' + d.spec_type + '）') : '-';

      drawer.setTitle('商品详情', 'ID ' + id);
      drawer.setBody('' +
        '<div class="pd-top">' +
          '<div class="pd-title-block">' +
            '<div class="pd-title">' + U.esc(title) + '</div>' +
            '<div class="pd-id"><span class="mono">ID ' + U.esc(id) + '</span><span>创建 ' + U.time(d.create_time || product.create_time) + '</span><span>更新 ' + U.time(d.update_time || product.update_time) + '</span></div>' +
          '</div>' +
          UI.badge(L.productText(status), L.productTone(status)) +
        '</div>' +
        '<div class="stat-grid">' +
          '<div class="stat"><div class="stat-label">售价</div><div class="stat-val accent">' + U.yuan(price) + '</div>' + (Number(d.original_price) > 0 ? '<div class="stat-sub">原价 ' + U.yuan(d.original_price) + '</div>' : '') + '</div>' +
          '<div class="stat"><div class="stat-label">总库存</div><div class="stat-val' + (Number(stock) <= 0 ? ' accent' : '') + '">' + U.esc(stock != null ? stock : '-') + '</div>' + (skus.length ? '<div class="stat-sub">' + skus.length + ' 个规格</div>' : '') + '</div>' +
          '<div class="stat"><div class="stat-label">已售</div><div class="stat-val">' + U.esc(sold != null ? sold : '-') + '</div></div>' +
        '</div>' +
        '<div class="pd-section">' +
          '<div class="pd-section-title">商品描述</div>' +
          '<div class="desc-box">' + (content ? U.esc(content) : '<span class="muted">暂无描述</span>') + '</div>' +
        '</div>' +
        '<div class="pd-section">' +
          '<div class="pd-section-title">商品图片 <small>' + (images.length ? '共 ' + images.length + ' 张，点击放大' : '') + '</small></div>' +
          (images.length
            ? '<div class="img-grid">' + images.map((u, i) =>
                '<button type="button" class="img-cell" data-img-index="' + i + '" aria-label="查看第 ' + (i + 1) + ' 张图片">' +
                  '<img src="' + U.esc(U.imgUrl(u)) + '" loading="lazy" decoding="async" alt="">' +
                  '<span class="img-idx">' + (i + 1) + '</span>' +
                '</button>').join('') + '</div>'
            : '<div class="img-edit-empty">暂无图片</div>') +
        '</div>' +
        (skus.length
          ? '<div class="pd-section">' +
              '<div class="pd-section-title">规格列表 <small>共 ' + skus.length + ' 个</small></div>' +
              '<div class="view-sku">' + skus.map(s =>
                '<div class="view-sku-row">' +
                  '<span class="vs-name">' + U.esc(s.sku_text || '默认规格') + '</span>' +
                  '<span class="vs-num">价格 <b class="price">' + U.yuan(s.price) + '</b></span>' +
                  '<span class="vs-num">库存 <b class="' + (Number(s.stock) <= 0 ? 'zero' : '') + '">' + U.esc(s.stock != null ? s.stock : '-') + '</b></span>' +
                '</div>').join('') + '</div>' +
            '</div>'
          : '') +
        '<div class="pd-section">' +
          '<div class="pd-section-title">其他信息</div>' +
          '<div class="kv-grid">' +
            '<div class="kv"><div class="kv-k">商品 ID</div><div class="kv-v mono">' + U.esc(id) + '</div></div>' +
            '<div class="kv"><div class="kv-k">发布店铺</div><div class="kv-v">' + U.esc(ps.user_name || Config.get().storeName) + '</div></div>' +
            '<div class="kv"><div class="kv-k">规格类型</div><div class="kv-v">' + U.esc(specText) + '</div></div>' +
            '<div class="kv"><div class="kv-k">状态原始值</div><div class="kv-v">' + U.esc(status == null ? '-' : status) + '（' + U.esc(L.productText(status)) + '）</div></div>' +
          '</div>' +
        '</div>'
      );
      drawer.setFooter(
        '<button type="button" class="btn btn-ghost" data-act="close">关闭</button>' +
        (Number(status) === 21 ? '<button type="button" class="btn btn-danger-soft" data-act="delete-product">' + U.icon('trash') + '删除</button>' : '') +
        '<button type="button" class="btn btn-soft" data-act="stock-edit">' + U.icon('layers') + '改库存</button>' +
        '<button type="button" class="btn btn-primary" data-act="edit">' + U.icon('edit') + '编辑商品</button>'
      );
      if (product.title && detail) {
        // 同步列表行中的标题（可能被外部修改）
      }
    }

    /* -------- 编辑模式 -------- */
    function enterEdit() {
      const d = detail || {};
      const product = productRef();
      const ps = (d.publish_shop && d.publish_shop[0]) || {};
      const title = product.title || d.title || ps.title || '';
      const price = d.price != null ? d.price : product.price;
      const stock = d.stock != null ? d.stock : product.stock;
      const content = detailContent(d);
      editImages = detailImages(d).slice();
      dirty = false;
      mode = 'edit';

      const skus = d.sku_items || [];
      let skuHtml = '';
      if (skus.length) {
        skuHtml = '<div class="pd-section">' +
          '<div class="pd-section-title">规格列表 <small>共 ' + skus.length + ' 个，可修改每个规格的价格和库存</small></div>' +
          '<div class="sku-form-head"><span>规格名称</span><span>价格（元）</span><span>库存</span></div>' +
          '<div class="sku-form-list">' + skus.map((s, i) =>
            '<div class="sku-form-row" data-sku-id="' + U.esc(s.sku_id) + '" data-idx="' + i + '">' +
              '<span class="sku-text">' + U.esc(s.sku_text || '默认规格') + '</span>' +
              '<input class="input" type="number" step="0.01" min="0" inputmode="decimal" data-edit-sku-price="' + i + '" value="' + (Number(s.price) / 100).toFixed(2) + '" aria-label="规格价格（元）">' +
              '<input class="input" type="number" step="1" min="0" inputmode="numeric" data-edit-sku-stock="' + i + '" value="' + U.esc(s.stock != null ? s.stock : 0) + '" aria-label="规格库存">' +
            '</div>').join('') + '</div>' +
        '</div>';
      }

      drawer.setTitle('编辑商品', 'ID ' + id);
      drawer.setBody('' +
        '<div class="form-grid">' +
          '<div class="field span-all"><label for="peTitle">商品标题<span class="req">*</span></label>' +
            '<input class="input" id="peTitle" type="text" value="' + U.esc(title) + '" placeholder="请输入商品标题" autocomplete="off"></div>' +
          '<div class="field"><label for="pePrice">商品价格（元）<span class="req">*</span></label>' +
            '<input class="input" id="pePrice" type="number" step="0.01" min="0" inputmode="decimal" value="' + (price != null ? (Number(price) / 100).toFixed(2) : '') + '" placeholder="例如 99.90"></div>' +
          '<div class="field"><label for="peStock">商品总库存<span class="req">*</span></label>' +
            '<input class="input" id="peStock" type="number" step="1" min="0" inputmode="numeric" value="' + U.esc(stock != null ? stock : '') + '" placeholder="总库存数量"></div>' +
          '<div class="field span-all"><label for="peContent">商品描述<span class="req">*</span></label>' +
            '<textarea class="textarea" id="peContent" rows="6" placeholder="请输入商品描述，支持换行">' + U.esc(content) + '</textarea></div>' +
          '<div class="field span-all"><label for="peFile">商品图片<span class="req">*</span></label>' +
            '<div class="img-mgr" id="peImgMgr">' +
              '<div class="img-edit-grid" id="pePreview"></div>' +
              '<div class="img-mgr-bar">' +
                '<button type="button" class="img-link-btn" data-act="img-link-toggle">' + U.icon('plus') + '粘贴图片链接</button>' +
                '<span class="img-mgr-count" id="peImgCount"></span>' +
              '</div>' +
              '<div class="img-link-row" id="peLinkRow" hidden>' +
                '<input class="input" id="peImgUrl" type="url" inputmode="url" placeholder="粘贴图片链接（https://…），回车添加" autocomplete="off" aria-label="图片链接">' +
                '<button type="button" class="btn btn-soft btn-sm" data-act="img-link-add">添加</button>' +
              '</div>' +
              '<input type="file" id="peFile" accept="image/*" multiple hidden>' +
              '<div class="field-hint">点击「上传图片」拍照或从相册选择，自动压缩后存入云端图床；第一张为封面，最多 ' + MAX_IMAGES + ' 张。</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
        skuHtml
      );
      drawer.setFooter(
        '<button type="button" class="btn btn-ghost" data-act="cancel-edit">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="save">' + U.icon('check') + '保存修改</button>'
      );
      renderEditPreview();
    }

    /* -------- 图片管理：预览 / 上传 / 排序 / 链接添加 -------- */
    function renderEditPreview() {
      const wrap = drawer.body.querySelector('#pePreview');
      if (!wrap) return;
      wrap.innerHTML = imgTilesHtml(editImages, uploadJobs) +
        (editImages.length + uploadJobs.length < MAX_IMAGES ? imgAddTileHtml() : '');
      const cnt = drawer.body.querySelector('#peImgCount');
      if (cnt) cnt.textContent = imgCountText(editImages, uploadJobs);
    }

    function triggerFilePick() {
      if (editImages.length + uploadJobs.length >= MAX_IMAGES) {
        Toast.error('商品图片最多 ' + MAX_IMAGES + ' 张');
        return;
      }
      const input = drawer.body.querySelector('#peFile');
      if (!input) return;
      input.value = '';
      input.click();
    }

    function addImageByUrl() {
      const input = drawer.body.querySelector('#peImgUrl');
      if (!input) return;
      const raw = String(input.value || '').trim();
      if (!raw) { input.focus(); return; }
      if (!/^https?:\/\/\S+$/i.test(raw)) {
        Toast.error('请输入以 http(s):// 开头的图片链接');
        input.focus();
        return;
      }
      if (editImages.indexOf(raw) !== -1) { Toast.error('该图片链接已添加过'); input.select(); return; }
      if (editImages.length + uploadJobs.length >= MAX_IMAGES) { Toast.error('商品图片最多 ' + MAX_IMAGES + ' 张'); return; }
      editImages.push(raw);
      input.value = '';
      dirty = true;
      renderEditPreview();
      Toast.success('已添加图片链接');
    }

    function handlePickedFiles(files) {
      const room = MAX_IMAGES - editImages.length - uploadJobs.length;
      if (room <= 0) { Toast.error('商品图片最多 ' + MAX_IMAGES + ' 张'); return; }
      const imgs = files.filter(function (f) {
        return f && (/^image\//i.test(f.type || '') || /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(f.name || ''));
      });
      if (!imgs.length) { Toast.error('请选择图片文件（JPG / PNG / WebP 等）'); return; }
      let list = imgs;
      if (list.length > room) {
        Toast.error('最多 ' + MAX_IMAGES + ' 张，已保留前 ' + room + ' 张');
        list = list.slice(0, room);
      }
      list.forEach(queueUpload);
    }

    function queueUpload(file) {
      const job = { id: 'j' + (++uploadSeq), name: file.name || '图片', preview: '' };
      try { job.preview = URL.createObjectURL(file); } catch (e) {}
      uploadJobs.push(job);
      uploading++;
      dirty = true;
      renderEditPreview();
      compressImage(file)
        .then(function (blob) { return uploadBlob(blob); })
        .then(function (url) {
          const i = uploadJobs.indexOf(job);
          if (i >= 0) uploadJobs.splice(i, 1);
          if (editImages.length < MAX_IMAGES) {
            editImages.push(url);
            dirty = true;
            if (alive) Toast.success('图片已上传');
          }
        })
        .catch(function (e) {
          const i = uploadJobs.indexOf(job);
          if (i >= 0) uploadJobs.splice(i, 1);
          if (alive) Toast.error('图片上传失败：' + ((e && e.message) || '未知错误'));
        })
        .then(function () {
          if (job.preview) { try { URL.revokeObjectURL(job.preview); } catch (e) {} }
          uploading = Math.max(0, uploading - 1);
          if (alive) renderEditPreview();
        });
    }

    /* -------- 轻量改库存（/product/edit/stock，不动价格与其他信息） -------- */
    function openStockEdit() {
      const d = detail || {};
      const product = productRef();
      const productId = Number(d.product_id || id);
      const skus = d.sku_items || [];
      const isMulti = skus.length > 0;
      const curStock = d.stock != null ? d.stock : product.stock;
      const body = isMulti
        ? '<div class="stock-edit-head"><span>规格名称</span><span>库存</span></div>' +
          '<div class="stock-edit-list">' + skus.map((s, i) =>
            '<div class="stock-edit-row" data-idx="' + i + '">' +
              '<span class="stock-edit-name">' + U.esc(s.sku_text || '默认规格') + '</span>' +
              '<input class="input" type="number" step="1" min="0" max="9999" inputmode="numeric" data-stock-input="' + i + '" value="' + U.esc(s.stock != null ? s.stock : 0) + '" aria-label="规格库存">' +
            '</div>').join('') + '</div>' +
          '<div class="field-hint">仅更新库存，不改价格与其他信息；多规格需逐个填写。</div>'
        : '<div class="field"><label for="psStock">商品总库存<span class="req">*</span></label>' +
            '<input class="input" id="psStock" type="number" step="1" min="0" max="9999" inputmode="numeric" value="' + U.esc(curStock != null ? curStock : 0) + '"></div>' +
          '<div class="field-hint">仅更新库存，不改价格与其他信息。</div>';
      Modal.open({
        title: '编辑库存',
        subtitle: '商品 ID ' + id,
        size: 'sm',
        body: body,
        footer: '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
          '<button type="button" class="btn btn-primary" data-act="ok">' + U.icon('check') + '保存库存</button>',
        onMount: function (c) {
          c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));
          const okBtn = c.foot.querySelector('[data-act="ok"]');
          okBtn.addEventListener('click', async function () {
            let payload;
            if (isMulti) {
              const items = [];
              for (let i = 0; i < skus.length; i++) {
                const inp = c.body.querySelector('[data-stock-input="' + i + '"]');
                const raw = (inp.value || '').trim();
                const n = parseInt(raw, 10);
                if (raw === '' || !isFinite(n) || n < 0 || n > 9999) {
                  Toast.error('第 ' + (i + 1) + ' 个规格库存填写有误（0-9999）');
                  inp.focus();
                  return;
                }
                items.push({ sku_id: Number(skus[i].sku_id), stock: n });
              }
              payload = { product_id: productId, sku_items: items };
            } else {
              const inp = c.body.querySelector('#psStock');
              const raw = (inp.value || '').trim();
              const n = parseInt(raw, 10);
              if (raw === '' || !isFinite(n) || n < 0 || n > 9999) {
                Toast.error('库存填写有误（0-9999）');
                inp.focus();
                return;
              }
              payload = { product_id: productId, stock: n };
            }
            c.setBusy(true);
            this.innerHTML = '<span class="spinner"></span>保存中…';
            try {
              await Api.write('/api/open/product/edit/stock', payload);
              c.close('done');
              Toast.success('库存已更新');
              // 同步本地详情与列表
              const merged = Object.assign({}, d);
              if (isMulti) {
                merged.sku_items = skus.map((s, i) => Object.assign({}, s, { stock: payload.sku_items[i].stock }));
                merged.stock = payload.sku_items.reduce((sum, x) => sum + x.stock, 0);
              } else {
                merged.stock = payload.stock;
              }
              putDetail(id, merged);
              detail = merged;
              const p = state.items.find(x => String(x.product_id) === id);
              if (p) p.stock = merged.stock;
              if (mode === 'view') renderView();
              renderList();
              U.Cache.delPrefix('list:products');
              load({ page: state.page, force: true });
            } catch (e) {
              c.setBusy(false);
              this.innerHTML = U.icon('check') + '保存库存';
              Toast.error('保存失败：' + Api.message(e));
            }
          });
        }
      });
    }

    /* -------- 删除商品（仅草稿箱 / 待发布） -------- */
    async function deleteProduct(btn) {
      const product = productRef();
      const ok = await Confirm.ask({
        title: '删除商品',
        message: '确定删除商品「' + (product.title || id) + '」？\n仅草稿箱 / 待发布的商品可删除；不会删除闲鱼 App 里已下架的商品，且不可恢复。',
        confirmText: '确认删除',
        danger: true
      });
      if (!ok) return;
      const restore = UI.btnLoading(btn, '删除中…');
      try {
        await Api.write('/api/open/product/delete', { product_id: Number(id) });
        Toast.success('商品已删除');
        U.Cache.delPrefix('list:products');
        dropDetail(id);
        state.items = state.items.filter(p => String(p.product_id) !== id);
        drawer.close('deleted');
        load({ page: state.page, force: true });
      } catch (e) {
        Toast.error('删除失败：' + Api.message(e));
        restore();
      }
    }

    async function saveEdit(btn) {
      if (saving) return;
      const body = drawer.body;
      const title = body.querySelector('#peTitle').value.trim();
      const priceStr = body.querySelector('#pePrice').value.trim();
      const stockStr = body.querySelector('#peStock').value.trim();
      const content = body.querySelector('#peContent').value.trim();
      const storeName = String(Config.get().storeName || '').trim();

      const fail = function (msg, sel) {
        Toast.error(msg);
        const el = sel && body.querySelector(sel);
        if (el) { el.focus(); try { el.select(); } catch (e) {} }
      };
      if (!title) return fail('请填写商品标题', '#peTitle');
      const priceNum = parseFloat(priceStr);
      if (priceStr === '' || !isFinite(priceNum) || priceNum < 0) return fail('请填写正确的商品价格', '#pePrice');
      const stockNum = parseInt(stockStr, 10);
      if (stockStr === '' || !isFinite(stockNum) || stockNum < 0) return fail('请填写正确的商品总库存', '#peStock');
      if (!content) return fail('请填写商品描述', '#peContent');
      if (uploading > 0 || uploadJobs.length) return fail('图片正在上传，请等待上传完成后再保存');
      const images = editImages.slice();
      if (!images.length) return fail('商品图片至少需要保留 1 张');
      if (images.length > MAX_IMAGES) return fail('商品图片最多只能 ' + MAX_IMAGES + ' 张（当前 ' + images.length + ' 张）');
      if (!storeName) return fail('请先在「系统设置」中填写店铺名称');

      const d = detail || {};
      const skus = d.sku_items || [];
      const skuItems = [];
      const skuRows = U.$$('.sku-form-row', body);
      for (let i = 0; i < skuRows.length; i++) {
        const row = skuRows[i];
        const pStr = row.querySelector('[data-edit-sku-price]').value.trim();
        const sStr = row.querySelector('[data-edit-sku-stock]').value.trim();
        const pNum = parseFloat(pStr), sNum = parseInt(sStr, 10);
        if (pStr === '' || !isFinite(pNum) || pNum < 0) { Toast.error('第 ' + (i + 1) + ' 个规格的价格填写有误'); return; }
        if (sStr === '' || !isFinite(sNum) || sNum < 0) { Toast.error('第 ' + (i + 1) + ' 个规格的库存填写有误'); return; }
        skuItems.push({
          sku_id: Number(skus[i].sku_id),
          sku_text: String(skus[i].sku_text || ''),
          price: Math.round(pNum * 100),
          stock: sNum,
          outer_id: String(skus[i].outer_id || '')
        });
      }

      const payload = {
        product_id: Number(id),
        price: Math.round(priceNum * 100),
        stock: stockNum,
        publish_shop: [{ user_name: storeName, title: title, content: content, images: images }]
      };
      if (skuItems.length) payload.sku_items = skuItems;

      saving = true;
      const restore = UI.btnLoading(btn, '保存中…');
      try {
        await Api.write('/api/open/product/edit', payload);
        // 更新本地缓存与列表
        const merged = Object.assign({}, d, {
          title: title,
          price: payload.price,
          stock: payload.stock,
          content: content,
          publish_shop: [Object.assign({}, (d.publish_shop && d.publish_shop[0]) || {}, { user_name: storeName, title: title, content: content, images: images })]
        });
        if (skuItems.length) merged.sku_items = skuItems;
        putDetail(id, merged);
        detail = merged;
        const product = state.items.find(p => String(p.product_id) === id);
        if (product) { product.title = title; product.price = payload.price; product.stock = payload.stock; }
        dirty = false;
        saving = false;
        renderView();
        renderList();
        Toast.success('商品已保存');
        U.Cache.delPrefix('list:products:');
        load({ page: state.page, force: true });
      } catch (e) {
        saving = false;
        Toast.error('保存失败：' + Api.message(e));
        restore();
      }
    }
  }

  /* ================= 新建商品（/api/open/product/create，支持多规格 sku_items） ================= */
  function createFormHtml(o) {
    return '' +
    '<div class="pc-form">' +
      '<div class="form-grid">' +
        '<div class="field span-all"><label for="pcTitle">商品标题<span class="req">*</span></label>' +
          '<input class="input" id="pcTitle" type="text" maxlength="60" placeholder="最多 30 个汉字（中文按 2 字符计）" autocomplete="off">' +
          '<div class="field-hint" id="pcTitleCount">0 / 60 字符</div></div>' +
        '<div class="field span-all"><label for="pcContent">商品描述<span class="req">*</span></label>' +
          '<textarea class="textarea" id="pcContent" rows="5" maxlength="5000" placeholder="商品描述，支持换行，不支持 HTML（至少 5 字符，最多 5000 字符）"></textarea>' +
          '<div class="field-hint" id="pcContentCount">0 / 5000 字符</div></div>' +
        '<div class="field"><label for="pcBizType">商品类型<span class="req">*</span></label>' +
          '<select class="select" id="pcBizType">' + optionsHtml(BIZ_TYPES, o.bizDefault) + '</select></div>' +
        '<div class="field"><label for="pcSpType">行业<span class="req">*</span></label>' +
          '<select class="select" id="pcSpType">' + optionsHtml(SP_BIZ_TYPES, o.spDefault) + '</select></div>' +
        '<div class="field span-all"><label for="pcCatSearch">商品类目<span class="req">*</span></label>' +
          '<div class="pc-cat-wrap">' +
            '<div class="pc-cat-search">' +
              '<span class="pc-cat-search-ico" aria-hidden="true">' + U.icon('search') + '</span>' +
              '<input class="input" id="pcCatSearch" type="search" placeholder="搜索全部类目（如 游戏币 / 会员 / 加速器），支持跨行业" autocomplete="off" aria-label="搜索商品类目">' +
            '</div>' +
            '<select class="select" id="pcCat" aria-label="选择商品类目"><option value="">正在加载类目…</option></select>' +
          '</div>' +
          '<div class="field-hint" id="pcCatHint">正在加载类目…</div></div>' +
        '<div class="field"><label for="pcShop">发布店铺<span class="req">*</span></label>' +
          '<select class="select" id="pcShop"><option value="' + U.esc(o.shopDefault) + '">' + U.esc(o.shopDefault || '加载中…') + '</option></select></div>' +
        '<div class="field"><label for="pcStuff">商品成色</label>' +
          '<select class="select" id="pcStuff">' + optionsHtml(STUFF_STATUSES, o.stuffDefault) + '</select></div>' +
        '<div class="field"><label for="pcExpressWay">物流方式</label>' +
          '<select class="select" id="pcExpressWay">' + optionsHtml(EXPRESS_WAYS, o.expressDefault) + '</select></div>' +
        '<div class="field" id="pcFeeField" hidden><label for="pcExpressFee">运费（元）</label>' +
          '<input class="input" id="pcExpressFee" type="number" step="0.01" min="0" inputmode="decimal" value="0" placeholder="0.00"></div>' +
        '<div class="field span-all"><label for="pcOuterId">商家编码（选填）</label>' +
          '<input class="input" id="pcOuterId" type="text" maxlength="64" placeholder="最多 64 字符" autocomplete="off"></div>' +
        '<div class="field span-all"><label for="pcSkuMode">规格</label>' +
          '<select class="select" id="pcSkuMode">' +
            '<option value="single">单规格（统一售价与库存）</option>' +
            '<option value="multi">多规格（先填规格名，再添加属性值）</option>' +
          '</select></div>' +
      '</div>' +

      '<div id="pcSingleFields" class="pc-block">' +
        '<div class="form-grid cols-3">' +
          '<div class="field"><label for="pcPrice">售价（元）<span class="req">*</span></label><input class="input" id="pcPrice" type="number" step="0.01" min="0.01" inputmode="decimal" placeholder="例如 9.90"></div>' +
          '<div class="field"><label for="pcStock">库存<span class="req">*</span></label><input class="input" id="pcStock" type="number" step="1" min="1" max="399960" inputmode="numeric" placeholder="≥ 1"></div>' +
          '<div class="field"><label for="pcOrigPrice">原价（元）</label><input class="input" id="pcOrigPrice" type="number" step="0.01" min="0" inputmode="decimal" placeholder="选填"></div>' +
        '</div>' +
      '</div>' +

      '<div id="pcMultiFields" class="pc-block" hidden>' +
        '<div class="pc-hint-line">先填写<b>规格名</b>（如 等级 / 颜色 / 天数），再为它<b>添加属性值</b>（如 30级1000W）。只有一个规格名时，每个属性值单独设置售价与库存；添加多个规格名会自动组合。</div>' +
        '<div class="pc-sku-groups" id="pcSkuGroups"></div>' +
        '<button type="button" class="btn btn-soft btn-sm pc-sku-add" data-act="pc-group-add">' + U.icon('plus') + '添加规格名</button>' +
        '<div class="pc-combos" id="pcComboWrap" hidden>' +
          '<div class="pc-combos-head"><b>规格组合</b><span id="pcComboCount"></span></div>' +
          '<div class="pc-combo-list" id="pcComboList"></div>' +
          '<div class="pc-combo-warn" id="pcComboWarn" hidden></div>' +
        '</div>' +
        '<div class="field-hint" style="margin-top:8px">多规格时：商品售价自动取所有规格/组合中的最低价，总库存为各规格/组合库存之和；至少 2 个规格/组合（最多 ' + MAX_SKUS + ' 个）。</div>' +
      '</div>' +

      '<div class="field span-all pc-block"><label>商品图片<span class="req">*</span></label>' +
        '<div class="img-mgr" id="pcImgMgr">' +
          '<div class="img-edit-grid" id="pcPreview"></div>' +
          '<div class="img-mgr-bar">' +
            '<button type="button" class="img-link-btn" data-act="pc-img-link-toggle">' + U.icon('plus') + '粘贴图片链接</button>' +
            '<span class="img-mgr-count" id="pcImgCount"></span>' +
          '</div>' +
          '<div class="img-link-row" id="pcLinkRow" hidden>' +
            '<input class="input" id="pcImgUrl" type="url" inputmode="url" placeholder="粘贴图片链接（https://…），回车添加" autocomplete="off" aria-label="图片链接">' +
            '<button type="button" class="btn btn-soft btn-sm" data-act="pc-img-link-add">添加</button>' +
          '</div>' +
          '<input type="file" id="pcFile" accept="image/*" multiple hidden>' +
          '<div class="field-hint">第一张为主图/封面，最多 ' + MAX_IMAGES + ' 张；上传自动压缩并存入云端图床。</div>' +
        '</div>' +
      '</div>' +

      '<div class="field span-all pc-block" id="pcPvWrap" hidden>' +
        '<label>商品属性 <span class="field-hint" id="pcPvNote"></span></label>' +
        '<div class="form-grid" id="pcPvList"></div>' +
      '</div>' +

      '<div class="pc-block">' +
        '<label class="pc-label" for="pcProvince">发货地 <span class="req">*</span></label>' +
        '<select class="select" id="pcAddrPick" hidden aria-label="选择商家发货地址"></select>' +
        '<div class="pc-addr-codes">' +
          '<input class="input" id="pcProvince" type="number" inputmode="numeric" placeholder="省代码 110000" aria-label="省代码">' +
          '<input class="input" id="pcCity" type="number" inputmode="numeric" placeholder="市代码 110100" aria-label="市代码">' +
          '<input class="input" id="pcDistrict" type="number" inputmode="numeric" placeholder="区代码 110106" aria-label="区代码">' +
        '</div>' +
        '<div class="field-hint" id="pcAddrHint">正在读取商家发货地址…（也可直接填写省 / 市 / 区代码）</div>' +
      '</div>' +
    '</div>';
  }

  function openCreate() {
    const prefs = loadCreatePrefs();
    const cfg = Config.get();
    let alive = true;
    let submitting = false;
    let dirty = false;
    let forceClose = false;

    let cImages = [];
    let cJobs = [];
    let cUploadSeq = 0;
    let cUploading = 0;

    let cats = [];
    let catSeq = 0;
    let catOptions = [];             // 当前下拉选项 [{ cid, sp, spName, c, global }]
    let catAllTimer = null;
    let selectedCat = null;          // { id, name, sp, spName }
    let props = [];
    let pvSeq = 0;
    let addresses = [];
    let shops = [];
    let skuGroups = [];              // [{ name, values: [{ val, price, stock, outer }] }]
    let skuCombos = {};              // 多规格名时：{ '0,1|1,0': { price, stock, outer } }

    const bizDefault = pickListValue(BIZ_TYPES, prefs.item_biz_type, 2);
    const spDefault = pickListValue(SP_BIZ_TYPES, prefs.sp_biz_type, 25);
    const stuffDefault = pickListValue(STUFF_STATUSES, prefs.stuff_status, 0);
    const expressDefault = pickListValue(EXPRESS_WAYS, prefs.express_way, 1);
    const shopDefault = String(cfg.storeName || '').trim();

    const drawer = Modal.open({
      variant: 'drawer',
      title: '新建商品',
      subtitle: '创建后为「待发布」，可在列表里再上架',
      body: createFormHtml({
        bizDefault: bizDefault, spDefault: spDefault, stuffDefault: stuffDefault,
        expressDefault: expressDefault, shopDefault: shopDefault
      }),
      footer: '<button type="button" class="btn btn-ghost" data-act="pc-cancel">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="pc-submit">' + U.icon('check') + '创建商品</button>',
      onBeforeClose: function () {
        if (forceClose) return true;
        if (submitting) return false;
        if (dirty) {
          Confirm.ask({
            title: '放弃新建的商品？',
            message: '当前填写的商品信息还没有创建，关闭后将丢失。',
            confirmText: '放弃并关闭',
            cancelText: '继续填写',
            danger: true
          }).then(function (ok) {
            if (ok) { forceClose = true; drawer.close('discard'); }
          });
          return false;
        }
        return true;
      },
      onClose: function () {
        alive = false;
        cJobs.forEach(function (j) { if (j.preview) { try { URL.revokeObjectURL(j.preview); } catch (e) {} } });
        cJobs = [];
      }
    });

    const $ = function (sel) { return drawer.body.querySelector(sel); };
    const bizSel = $('#pcBizType'), spSel = $('#pcSpType'), catSel = $('#pcCat'), catSearch = $('#pcCatSearch'), catHint = $('#pcCatHint');
    const pvWrap = $('#pcPvWrap'), pvListEl = $('#pcPvList'), pvNote = $('#pcPvNote');
    const modeSel = $('#pcSkuMode');
    const skuGroupsEl = $('#pcSkuGroups'), comboWrapEl = $('#pcComboWrap'), comboListEl = $('#pcComboList');
    const comboCountEl = $('#pcComboCount'), comboWarnEl = $('#pcComboWarn');
    const feeField = $('#pcFeeField'), feeSel = $('#pcExpressWay');
    const provEl = $('#pcProvince'), cityEl = $('#pcCity'), distEl = $('#pcDistrict'), addrPick = $('#pcAddrPick'), addrHint = $('#pcAddrHint');

    /* -------- 字数统计 -------- */
    function updateCounts() {
      const tEl = $('#pcTitleCount');
      if (tEl) {
        const n = weightedLen($('#pcTitle').value);
        tEl.textContent = n + ' / 60 字符' + (n > 60 ? '（超出，无法创建）' : '');
        tEl.classList.toggle('is-warn', n > 60);
      }
      const cEl = $('#pcContentCount');
      if (cEl) {
        const n = weightedLen($('#pcContent').value);
        cEl.textContent = n + ' / 5000 字符' + (n > 5000 ? '（超出，无法创建）' : '');
        cEl.classList.toggle('is-warn', n > 5000);
      }
    }

    /* -------- 规格：先填规格名，再逐个添加属性值 -------- */
    function newSkuValue() { return { val: '', price: '', stock: '', outer: '' }; }
    function newSkuGroup() { return { name: '', values: [newSkuValue()] }; }
    function initSkuGroups() {
      // 第一组默认给 2 个属性值，方便直接输入规格名后填两个属性
      skuGroups = [{ name: '', values: [newSkuValue(), newSkuValue()] }];
      skuCombos = {};
    }
    function skuMultiGroup() { return skuGroups.length >= 2; }
    function skuComboDefs() {
      const n = skuGroups.length;
      if (n < 2) return [];
      let acc = [{ key: '', parts: [] }];
      for (let g = 0; g < n; g++) {
        const vals = skuGroups[g].values.length ? skuGroups[g].values : [newSkuValue()];
        const next = [];
        for (let a = 0; a < acc.length; a++) {
          for (let v = 0; v < vals.length; v++) {
            next.push({
              key: acc[a].key ? (acc[a].key + '|' + g + ',' + v) : (g + ',' + v),
              parts: acc[a].parts.concat([{ g: g, v: v }])
            });
          }
        }
        acc = next;
      }
      return acc.map(function (it) {
        const labels = it.parts.map(function (pt) {
          const grp = skuGroups[pt.g];
          const nm = String(grp.name || '').trim() || ('规格' + (pt.g + 1));
          const vl = String((grp.values[pt.v] && grp.values[pt.v].val) || '').trim() || '未填';
          return nm + ':' + vl;
        });
        return { key: it.key, parts: it.parts, skuText: labels.join(';'), label: labels.join(' · ') };
      });
    }
    function skuValueRowHtml(g, v, multiGroup) {
      const val = skuGroups[g].values[v] || newSkuValue();
      const ph = g === 0 ? '属性值，如 30级1000W' : '属性值，如 国服';
      return '<div class="pc-attr-row" data-vrow="' + g + ':' + v + '">' +
        '<div class="pc-sku-top">' +
          '<input class="input" data-v-text type="text" maxlength="20" placeholder="' + ph + '" value="' + U.esc(val.val) + '" aria-label="属性值" autocomplete="off">' +
          '<button type="button" class="icon-btn pc-sku-del" data-act="pc-value-del" aria-label="删除此属性值">' + U.icon('x') + '</button>' +
        '</div>' +
        '<div class="pc-sku-nums"' + (multiGroup ? ' hidden' : '') + '>' +
          '<input class="input" data-v-price type="number" step="0.01" min="0.01" inputmode="decimal" placeholder="售价（元）" value="' + U.esc(val.price) + '" aria-label="属性值售价（元）">' +
          '<input class="input" data-v-stock type="number" step="1" min="0" max="9999" inputmode="numeric" placeholder="库存" value="' + U.esc(val.stock) + '" aria-label="属性值库存">' +
          '<input class="input" data-v-outer type="text" maxlength="64" placeholder="编码（选填）" value="' + U.esc(val.outer) + '" aria-label="属性值编码" autocomplete="off">' +
        '</div>' +
      '</div>';
    }
    function skuGroupHtml(g, multiGroup) {
      const grp = skuGroups[g];
      return '<div class="pc-sku-group" data-group="' + g + '">' +
        '<div class="pc-group-head">' +
          '<span class="pc-group-idx">规格 ' + (g + 1) + '</span>' +
          '<input class="input pc-group-name" data-g-name type="text" maxlength="8" placeholder="规格名，如 等级 / 颜色" value="' + U.esc(grp.name) + '" aria-label="规格名" autocomplete="off">' +
          (skuGroups.length > 1 ? '<button type="button" class="icon-btn pc-sku-del" data-act="pc-group-del" aria-label="删除此规格名">' + U.icon('x') + '</button>' : '') +
        '</div>' +
        '<div class="pc-group-body">' +
          '<div class="pc-group-sub"><span>属性值</span><span class="pc-group-tip">' + (multiGroup ? '多规格名会自动组合' : '每个属性值单独设置售价与库存') + '</span></div>' +
          grp.values.map(function (_, v) { return skuValueRowHtml(g, v, multiGroup); }).join('') +
          '<button type="button" class="btn btn-ghost btn-sm pc-value-add" data-act="pc-value-add">' + U.icon('plus') + '添加属性值</button>' +
        '</div>' +
      '</div>';
    }
    function renderSkuCombos() {
      if (!comboWrapEl) return;
      if (!skuMultiGroup()) { comboWrapEl.hidden = true; comboListEl.innerHTML = ''; return; }
      comboWrapEl.hidden = false;
      const defs = skuComboDefs();
      const over = defs.length > MAX_SKUS;
      if (comboWarnEl) {
        comboWarnEl.hidden = !over;
        comboWarnEl.textContent = over ? ('当前共 ' + defs.length + ' 个规格组合，超过上限 ' + MAX_SKUS + ' 个；请减少属性值，否则无法创建。') : '';
      }
      if (comboCountEl) comboCountEl.textContent = defs.length + ' 个' + (over ? '（超出上限）' : '');
      if (over) { comboListEl.innerHTML = ''; return; }

      // 增删规格名 / 属性值后重排组合时，尽量按「组合文字」把已填的价格/库存/编码带到对应组合；
      // 仅改名导致文字对不上时，再按原位置兜底，避免误删已填数据。
      const oldByKey = {};
      const oldByLabel = {};
      const oldRows = U.$$('[data-ck]', comboListEl);
      oldRows.forEach(function (row) {
        const k = row.getAttribute('data-ck');
        const cb = skuCombos[k] || { price: '', stock: '', outer: '' };
        const p = row.querySelector('[data-c-price]');
        const st = row.querySelector('[data-c-stock]');
        const ou = row.querySelector('[data-c-outer]');
        const cur = { price: p ? p.value : (cb.price || ''), stock: st ? st.value : (cb.stock || ''), outer: ou ? ou.value : (cb.outer || '') };
        oldByKey[k] = cur;
        const lab = row.querySelector('.pc-combo-label');
        const txt = lab ? String(lab.title || lab.textContent || '') : '';
        if (txt) oldByLabel[txt] = cur;
      });
      Object.keys(skuCombos).forEach(function (k) { if (!oldByKey[k]) oldByKey[k] = skuCombos[k]; });
      const next = {};
      defs.forEach(function (d) {
        next[d.key] = oldByLabel[d.skuText] || oldByKey[d.key] || { price: '', stock: '', outer: '' };
      });
      skuCombos = next;

      comboListEl.innerHTML = defs.map(function (d) {
        const cb = skuCombos[d.key] || { price: '', stock: '', outer: '' };
        return '<div class="pc-combo-row" data-ck="' + U.esc(d.key) + '">' +
          '<div class="pc-combo-label" title="' + U.esc(d.skuText) + '">' + U.esc(d.label) + '</div>' +
          '<div class="pc-sku-nums">' +
            '<input class="input" data-c-price type="number" step="0.01" min="0.01" inputmode="decimal" placeholder="售价（元）" value="' + U.esc(cb.price) + '" aria-label="组合售价（元）">' +
            '<input class="input" data-c-stock type="number" step="1" min="0" max="9999" inputmode="numeric" placeholder="库存" value="' + U.esc(cb.stock) + '" aria-label="组合库存">' +
            '<input class="input" data-c-outer type="text" maxlength="64" placeholder="编码（选填）" value="' + U.esc(cb.outer) + '" aria-label="组合编码" autocomplete="off">' +
          '</div>' +
        '</div>';
      }).join('');
    }
    function renderSkuEditor() {
      if (!skuGroupsEl) return;
      const multiGroup = skuMultiGroup();
      skuGroupsEl.innerHTML = skuGroups.map(function (_, g) { return skuGroupHtml(g, multiGroup); }).join('');
      if (multiGroup) renderSkuCombos();
      else if (comboWrapEl) { comboWrapEl.hidden = true; comboListEl.innerHTML = ''; }
    }
    function syncComboLabels() {
      if (!comboWrapEl || comboWrapEl.hidden) return;
      const map = {};
      skuComboDefs().forEach(function (d) { map[d.key] = d; });
      U.$$('[data-ck]', comboListEl).forEach(function (row) {
        const d = map[row.getAttribute('data-ck')];
        if (!d) return;
        const lab = row.querySelector('.pc-combo-label');
        if (lab) { lab.textContent = d.label; lab.title = d.skuText; }
      });
    }
    function syncSkuMode() {
      const multi = modeSel.value === 'multi';
      $('#pcSingleFields').hidden = multi;
      $('#pcMultiFields').hidden = !multi;
      if (multi) {
        if (!skuGroups.length) initSkuGroups();
        renderSkuEditor();
      }
    }
    function addSkuGroup() {
      if (skuGroups.length >= 8) { Toast.error('规格名最多 8 个'); return; }
      if (skuGroups.length >= 1) {
        const total = (skuGroups.length + 1 >= 2)
          ? skuGroups.reduce(function (acc, g) { return acc * Math.max(1, g.values.length); }, 1)
          : 0;
        if (total > MAX_SKUS) { Toast.error('添加后会有 ' + total + ' 个规格组合，超过上限 ' + MAX_SKUS + ' 个，请先减少属性值'); return; }
      }
      skuGroups.push(newSkuGroup());
      dirty = true;
      renderSkuEditor();
      const names = U.$$('[data-g-name]', skuGroupsEl);
      if (names.length) { const last = names[names.length - 1]; try { last.focus(); last.scrollIntoView({ block: 'center' }); } catch (e) {} }
    }
    function removeSkuGroup(g) {
      if (skuGroups.length <= 1) { Toast.error('至少保留 1 个规格名'); return; }
      skuGroups.splice(g, 1);
      dirty = true;
      renderSkuEditor();
    }
    function addSkuValue(g) {
      const grp = skuGroups[g];
      if (!grp) return;
      if (grp.values.length >= MAX_SKUS) { Toast.error('每个规格名最多添加 ' + MAX_SKUS + ' 个属性值'); return; }
      if (skuGroups.length >= 2) {
        const product = skuGroups.reduce(function (acc, gg, i) { return acc * Math.max(1, i === g ? gg.values.length + 1 : gg.values.length); }, 1);
        if (product > MAX_SKUS) { Toast.error('添加后规格组合会达到 ' + product + ' 个，超过上限 ' + MAX_SKUS + ' 个'); return; }
      }
      grp.values.push(newSkuValue());
      dirty = true;
      renderSkuEditor();
      const rows = U.$$('[data-group="' + g + '"] [data-vrow]', skuGroupsEl);
      if (rows.length) {
        const inp = rows[rows.length - 1].querySelector('[data-v-text]');
        if (inp) { try { inp.focus(); inp.scrollIntoView({ block: 'center' }); } catch (e) {} }
      }
    }
    function removeSkuValue(g, v) {
      const grp = skuGroups[g];
      if (!grp) return;
      if (grp.values.length <= 1) { Toast.error('每个规格名至少保留 1 个属性值'); return; }
      grp.values.splice(v, 1);
      dirty = true;
      renderSkuEditor();
    }
    /* 提交前把 DOM 当前值同步回模型，再按「规格名 × 属性值」生成 / 校验 SKU */
    function syncSkuFromDom() {
      U.$$('[data-group]', skuGroupsEl).forEach(function (card) {
        const g = Number(card.getAttribute('data-group'));
        const grp = skuGroups[g];
        if (!grp) return;
        const nm = card.querySelector('[data-g-name]');
        if (nm) grp.name = nm.value;
        U.$$('[data-vrow]', card).forEach(function (row) {
          const v = Number(String(row.getAttribute('data-vrow') || '').split(':')[1]);
          const val = grp.values[v];
          if (!val) return;
          const t = row.querySelector('[data-v-text]'); if (t) val.val = t.value;
          const p = row.querySelector('[data-v-price]'); if (p) val.price = p.value;
          const st = row.querySelector('[data-v-stock]'); if (st) val.stock = st.value;
          const o = row.querySelector('[data-v-outer]'); if (o) val.outer = o.value;
        });
      });
      if (skuMultiGroup() && comboListEl) {
        U.$$('[data-ck]', comboListEl).forEach(function (row) {
          const k = row.getAttribute('data-ck');
          const cb = skuCombos[k] || (skuCombos[k] = { price: '', stock: '', outer: '' });
          const p = row.querySelector('[data-c-price]'); if (p) cb.price = p.value;
          const st = row.querySelector('[data-c-stock]'); if (st) cb.stock = st.value;
          const o = row.querySelector('[data-c-outer]'); if (o) cb.outer = o.value;
        });
      }
    }
    function validateAndBuildSkus() {
      syncSkuFromDom();
      const groups = skuGroups;
      if (!groups.length) return { error: '请先填写规格名（如 等级 / 颜色）', el: skuGroupsEl };
      const names = [];
      for (let g = 0; g < groups.length; g++) {
        const nm = String(groups[g].name || '').trim();
        const nEl = skuGroupsEl.querySelector('[data-group="' + g + '"] [data-g-name]');
        if (!nm) return { error: '请填写第 ' + (g + 1) + ' 个规格名（如 等级 / 颜色）', el: nEl };
        if (/[:：;；\r\n]/.test(nm)) return { error: '第 ' + (g + 1) + ' 个规格名不能包含冒号或分号', el: nEl };
        if (Array.from(nm).length > 4) return { error: '规格名「' + nm + '」超过 4 个字，请缩短', el: nEl };
        if (names.some(function (x) { return x.toLowerCase() === nm.toLowerCase(); })) return { error: '规格名「' + nm + '」重复了，请修改', el: nEl };
        names.push(nm);
        groups[g].name = nm;
        if (!groups[g].values.length) return { error: '规格「' + nm + '」还没有属性值，请点「添加属性值」', el: nEl };
        const seen = {};
        for (let v = 0; v < groups[g].values.length; v++) {
          const val = groups[g].values[v];
          const txt = String(val.val || '').trim();
          const vEl = skuGroupsEl.querySelector('[data-vrow="' + g + ':' + v + '"] [data-v-text]');
          if (!txt) return { error: '请填写规格「' + nm + '」的第 ' + (v + 1) + ' 个属性值（如 30级1000W）', el: vEl };
          if (/[:：;；\r\n]/.test(txt)) return { error: '属性值「' + txt + '」不能包含冒号或分号', el: vEl };
          if (Array.from(txt).length > 20) return { error: '规格「' + nm + '」的属性值「' + txt.slice(0, 12) + '…」超过 20 个字', el: vEl };
          if (seen[txt]) return { error: '规格「' + nm + '」下的属性值「' + txt + '」重复了', el: vEl };
          seen[txt] = 1;
          val.val = txt;
        }
      }

      const skus = [];
      if (groups.length === 1) {
        const nm = groups[0].name;
        groups[0].values.forEach(function (val, v) {
          const row = skuGroupsEl.querySelector('[data-vrow="0:' + v + '"]');
          skus.push({
            text: nm + ':' + val.val,
            priceStr: String(val.price || '').trim(), stockStr: String(val.stock || '').trim(), outerStr: String(val.outer || '').trim(),
            priceEl: row && row.querySelector('[data-v-price]'), stockEl: row && row.querySelector('[data-v-stock]'), outerEl: row && row.querySelector('[data-v-outer]'),
            label: '属性「' + val.val + '」'
          });
        });
      } else {
        const defs = skuComboDefs();
        if (defs.length > MAX_SKUS) return { error: '规格组合共 ' + defs.length + ' 个，超过上限 ' + MAX_SKUS + ' 个，请减少属性值', el: comboWarnEl };
        defs.forEach(function (d) {
          const cb = skuCombos[d.key] || {};
          const row = comboListEl.querySelector('[data-ck="' + d.key + '"]');
          skus.push({
            text: d.skuText,
            priceStr: String(cb.price || '').trim(), stockStr: String(cb.stock || '').trim(), outerStr: String(cb.outer || '').trim(),
            priceEl: row && row.querySelector('[data-c-price]'), stockEl: row && row.querySelector('[data-c-stock]'), outerEl: row && row.querySelector('[data-c-outer]'),
            label: '组合「' + d.skuText + '」'
          });
        });
      }
      if (skus.length < 2) return { error: '多规格至少需要 2 个属性值 / 组合，请点「添加属性值」再添加一个', el: skuGroupsEl.querySelector('[data-act="pc-value-add"]') };
      if (skus.length > MAX_SKUS) return { error: '规格最多 ' + MAX_SKUS + ' 个（当前 ' + skus.length + ' 个）', el: skuGroupsEl };

      const items = [];
      const seenText = {};
      let sumStock = 0, minPrice = Infinity;
      for (let i = 0; i < skus.length; i++) {
        const s = skus[i];
        if (seenText[s.text]) return { error: s.label + ' 重复了，请修改', el: s.priceEl };
        seenText[s.text] = 1;
        const pNum = parseFloat(s.priceStr);
        if (s.priceStr === '' || !isFinite(pNum) || Math.round(pNum * 100) < 1) return { error: s.label + ' 的售价填写有误（最低 0.01 元）', el: s.priceEl };
        const cents = Math.round(pNum * 100);
        if (cents > 9999999900) return { error: s.label + ' 的售价超出范围', el: s.priceEl };
        if (!/^\d+$/.test(s.stockStr)) return { error: s.label + ' 的库存请填写 0 ~ 9999 的整数', el: s.stockEl };
        const st = parseInt(s.stockStr, 10);
        if (st > 9999) return { error: s.label + ' 的库存不能超过 9999', el: s.stockEl };
        if (weightedLen(s.outerStr) > 64) return { error: s.label + ' 的编码超过 64 字符', el: s.outerEl };
        items.push({ price: cents, stock: st, sku_text: s.text, outer_id: s.outerStr });
        sumStock += st;
        if (cents < minPrice) minPrice = cents;
      }
      if (sumStock < 1) return { error: '多规格商品的总库存至少为 1，请给任意规格填写库存', el: skus[0].stockEl };
      if (sumStock > 399960) return { error: '多规格商品的总库存不能超过 399960，请调低各规格库存', el: skus[0].stockEl };
      return { items: items, price: minPrice, stock: sumStock };
    }

    /* -------- 物流方式 -------- */
    function syncExpressFee() {
      feeField.hidden = parseInt(feeSel.value, 10) !== 3;
    }

    /* -------- 类目 / 属性 -------- */
    async function loadCategories() {
      const item = parseInt(bizSel.value, 10);
      const sp = parseInt(spSel.value, 10);
      const seq = ++catSeq;
      clearTimeout(catAllTimer);
      selectedCat = null;
      cats = [];
      catOptions = [];
      pvSeq++;
      props = [];
      pvListEl.innerHTML = '';
      pvNote.textContent = '';
      pvWrap.hidden = true;
      catSearch.value = '';
      catSearch.disabled = true;
      catSel.disabled = true;
      catSel.innerHTML = '<option value="">正在加载类目…</option>';
      catHint.textContent = '正在加载类目…';
      try {
        const data = await Api.read('/api/open/product/category/list', { item_biz_type: item, sp_biz_type: sp });
        if (seq !== catSeq || !alive) return;
        cats = (data && data.list) || [];
        catSearch.disabled = false;
        renderCatOptions();
      } catch (e) {
        if (seq !== catSeq || !alive) return;
        cats = [];
        catSel.disabled = true;
        catSel.innerHTML = '<option value="">类目加载失败</option>';
        catHint.innerHTML = '类目加载失败：' + U.esc(Api.message(e)) + ' <button type="button" class="img-link-btn" data-act="pc-cat-reload">重试</button>';
      }
    }

    /* 全局类目搜索：输入关键词后按需拉取「当前商品类型下全部行业」的类目并缓存 */
    function ensureAllCatsLoaded() {
      const item = parseInt(bizSel.value, 10);
      const rec = ALL_CATS_CACHE[String(item)];
      if (rec && rec.state === 'ready' && rec.items && rec.items.length) return;
      if (rec && rec.state === 'loading' && rec.promise) return;
      if (rec && rec.state === 'error' && Date.now() - (rec.failedAt || 0) < ALL_CATS_RETRY_MS) return;
      ensureAllCats(item).then(function () {
        if (alive && parseInt(bizSel.value, 10) === item) renderCatOptions();
      }, function () {
        if (alive && parseInt(bizSel.value, 10) === item) renderCatOptions();
      });
      renderCatOptions();   // 立即显示「正在加载全部类目…」
    }
    function scheduleAllCats() {
      clearTimeout(catAllTimer);
      const kw = String(catSearch.value || '').trim();
      if (!kw) return;
      const item = parseInt(bizSel.value, 10);
      const rec = ALL_CATS_CACHE[String(item)];
      if (rec && rec.state === 'ready' && rec.items && rec.items.length) return;
      if (rec && rec.state === 'error' && Date.now() - (rec.failedAt || 0) < ALL_CATS_RETRY_MS) return;
      catAllTimer = setTimeout(function () {
        if (!alive) return;
        if (!String(catSearch.value || '').trim()) return;
        ensureAllCatsLoaded();
      }, 220);
    }

    function renderCatOptions() {
      const item = parseInt(bizSel.value, 10);
      const curSp = parseInt(spSel.value, 10);
      const spOpt = spSel.options[spSel.selectedIndex];
      const curSpName = spOpt ? String(spOpt.textContent || '') : '';
      const kwRaw = String(catSearch.value || '').trim();
      const kw = kwRaw.toLowerCase();
      const rec = ALL_CATS_CACHE[String(item)];
      const allReady = !!(rec && rec.state === 'ready' && rec.items && rec.items.length);
      const allLoading = !!(rec && rec.state === 'loading');
      const allError = !!(rec && rec.state === 'error');
      const curLoaded = cats.length > 0;

      const hits = [];
      const seen = {};
      function push(c, sp, spName, isGlobal) {
        const cid = String(c.channel_cat_id != null ? c.channel_cat_id : '');
        if (!cid) return;
        const key = sp + '|' + cid;
        if (seen[key]) return;
        seen[key] = 1;
        hits.push({ c: c, cid: cid, sp: Number(sp), spName: String(spName || ''), global: !!isGlobal });
      }
      if (!kw) {
        cats.forEach(function (c) { push(c, curSp, curSpName, false); });
      } else {
        // 1) 当前行业优先（已加载的当前行业类目，输入即时反馈）
        cats.forEach(function (c) {
          const name = String(c.channel_cat_name || '');
          const cid = String(c.channel_cat_id || '');
          if ((name + ' ' + cid + ' ' + curSpName).toLowerCase().indexOf(kw) !== -1) push(c, curSp, curSpName, false);
        });
        // 2) 全局：全部行业
        if (allReady) {
          rec.items.forEach(function (it) {
            if (it.hay.indexOf(kw) === -1) return;
            if (seen[it.sp + '|' + it.id]) return;
            push(it.c, it.sp, it.spName, it.sp !== curSp || !curLoaded);
          });
        }
      }

      const capped = hits.length > CAT_RENDER_LIMIT;
      const shown = hits.slice(0, CAT_RENDER_LIMIT);
      catOptions = shown;

      let html = '<option value="">' + U.esc(selectedCat
        ? ('已选：' + selectedCat.name + '（可重新选择）')
        : ('请选择类目' + (kw && shown.length ? '（匹配 ' + hits.length + ' 个）' : ''))) + '</option>';
      shown.forEach(function (h, i) {
        const nm = String(h.c.channel_cat_name || h.cid);
        const label = h.global ? ('『' + (h.spName || '其他行业') + '』' + nm) : nm;
        const sel = selectedCat && selectedCat.id === h.cid && String(selectedCat.sp) === String(h.sp);
        html += '<option value="c' + i + '"' + (sel ? ' selected' : '') + '>' + U.esc(label) + '</option>';
      });
      catSel.innerHTML = html;
      catSel.disabled = !shown.length && !selectedCat ? true : !shown.length;
      if (selectedCat) {
        const idx = shown.findIndex(function (h) { return h.cid === selectedCat.id && String(h.sp) === String(selectedCat.sp); });
        if (idx >= 0) { catSel.value = 'c' + idx; catSel.disabled = false; }
        else catSel.value = '';
      }

      if (selectedCat) {
        let s = '已选类目：' + selectedCat.name + '（' + selectedCat.id + '）';
        if (selectedCat.spName) s += ' · 行业：' + selectedCat.spName;
        if (kw) s += '；关键词匹配 ' + hits.length + ' 个';
        else if (shown.length > 300) s += '；当前类目较多，输入关键词可搜索全部行业';
        if (allLoading) s += '（正在加载全部类目…）';
        catHint.textContent = s;
        return;
      }
      if (!kw) {
        if (!curLoaded) {
          catHint.textContent = allLoading ? '正在加载类目…' : '当前类型 / 行业下没有类目，请切换后重试';
        } else if (cats.length > shown.length) {
          catHint.textContent = '共 ' + cats.length + ' 个类目，当前显示 ' + shown.length + ' 个 · 输入关键词可搜索全部行业';
        } else {
          catHint.textContent = '共 ' + cats.length + ' 个类目 · 输入关键词可搜索全部行业（如 游戏币 / 会员 / 加速器）';
        }
        return;
      }
      if (allReady) {
        if (!hits.length) {
          catHint.textContent = '全部行业共 ' + rec.items.length + ' 个类目中，没有匹配「' + kwRaw + '」的类目，换个关键词试试';
        } else {
          let s = '全局搜索：全部行业共 ' + rec.items.length + ' 个类目，匹配 ' + hits.length + ' 个';
          if (capped) s += '；仅显示前 ' + CAT_RENDER_LIMIT + ' 个，继续输入可缩小范围';
          catHint.textContent = s;
        }
      } else if (allLoading) {
        catHint.textContent = hits.length
          ? ('当前行业匹配 ' + hits.length + ' 个 · 正在加载全部类目以全局搜索…')
          : '当前行业无匹配 · 正在加载全部类目以全局搜索…';
      } else if (allError) {
        catHint.textContent = hits.length
          ? ('全局搜索加载失败（' + rec.err + '），仅显示当前行业匹配 ' + hits.length + ' 个')
          : ('全局搜索加载失败：' + rec.err + '；可切换行业或修改关键词重试');
      } else {
        catHint.textContent = hits.length
          ? ('当前行业匹配 ' + hits.length + ' 个 · 正在准备全局搜索…')
          : '当前行业无匹配 · 正在准备全局搜索…';
      }
    }

    async function loadPv() {
      const seq = ++pvSeq;
      props = [];
      pvListEl.innerHTML = '';
      if (!selectedCat) { pvWrap.hidden = true; pvNote.textContent = ''; return; }
      pvWrap.hidden = false;
      pvNote.textContent = '正在加载属性…';
      try {
        const data = await Api.read('/api/open/product/pv/list', {
          item_biz_type: parseInt(bizSel.value, 10),
          sp_biz_type: parseInt(spSel.value, 10),
          channel_cat_id: selectedCat.id
        });
        if (seq !== pvSeq || !alive) return;
        props = (data && data.list) || [];
        renderPvList();
        pvNote.textContent = props.length ? ('共 ' + props.length + ' 项，带 * 为必填') : '该类目没有需要填写的属性';
      } catch (e) {
        if (seq !== pvSeq || !alive) return;
        props = [];
        renderPvList();
        pvNote.textContent = '属性加载失败：' + Api.message(e) + '（不选属性也可以直接创建）';
      }
    }

    function renderPvList() {
      if (!props.length) { pvListEl.innerHTML = ''; return; }
      pvListEl.innerHTML = props.map(function (p, i) {
        const req = Number(p.required) === 1;
        const items = p.items || [];
        return '<div class="field"><label for="pcPv_' + i + '">' + U.esc(p.property_name || p.property_id || '属性') + (req ? '<span class="req">*</span>' : '') + '</label>' +
          '<select class="select" id="pcPv_' + i + '" data-pc-pv="' + i + '">' +
            '<option value="">' + (req ? '请选择' : '不选择') + '</option>' +
            items.map(function (it) {
              return '<option value="' + U.esc(it.value_id) + '">' + U.esc(it.value_name || it.value_id) + '</option>';
            }).join('') +
          '</select></div>';
      }).join('');
    }

    /* -------- 发布店铺 / 商家地址 -------- */
    async function loadShops() {
      try {
        const data = await Api.read('/api/open/user/authorize/list', {});
        if (!alive) return;
        const list = ((data && data.list) || []).filter(function (s) { return s && s.user_name; });
        const prefer = String(cfg.storeName || '').trim();
        const sel = $('#pcShop');
        if (!sel) return;
        if (!list.length) {
          sel.innerHTML = '<option value="' + U.esc(prefer) + '">' + U.esc(prefer || '（未读取到店铺，请先在系统设置填写店铺名称）') + '</option>';
          return;
        }
        shops = list;
        let idx = list.findIndex(function (s) { return s.user_name === prefer; });
        if (idx < 0) idx = list.findIndex(function (s) { return s.is_valid; });
        if (idx < 0) idx = 0;
        sel.innerHTML = list.map(function (s) {
          const name = s.shop_name || s.user_nick || s.user_name;
          return '<option value="' + U.esc(s.user_name) + '">' + U.esc(name + '（' + s.user_name + '）' + (s.is_valid === false ? ' · 授权失效' : '')) + '</option>';
        }).join('');
        sel.value = list[idx].user_name;
      } catch (e) { /* 保留默认店铺名 */ }
    }

    function applyAddress(i) {
      const a = addresses[i];
      if (!a) return;
      provEl.value = a.province || '';
      cityEl.value = a.city || '';
      distEl.value = a.district || '';
      addrHint.textContent = '使用商家发货地址' + (a.region ? '：' + a.region : '') + '；可切换或手动改代码';
    }

    async function loadAddresses() {
      try {
        let data = null;
        try { data = await Api.read('/api/open/user/address/list', { type: 1 }); } catch (e) { data = null; }
        if (!alive) return;
        let list = (data && data.list) || [];
        if (!list.length) {
          try {
            const d2 = await Api.read('/api/open/user/address/list', {});
            if (!alive) return;
            list = (d2 && d2.list) || [];
          } catch (e2) {}
        }
        addresses = list.filter(function (a) { return a && a.province && a.city && a.district; });
        if (addresses.length) {
          let defIdx = addresses.findIndex(function (a) { return a.is_def; });
          if (defIdx < 0) defIdx = 0;
          addrPick.innerHTML = addresses.map(function (a, i) {
            return '<option value="' + i + '">' + U.esc((a.region || (a.province + '/' + a.city + '/' + a.district)) + ' · ' + (a.contact_name || '') + (a.is_def ? '（默认）' : '')) + '</option>';
          }).join('');
          addrPick.hidden = false;
          addrPick.value = String(defIdx);
          applyAddress(defIdx);
        } else {
          addrPick.hidden = true;
          if (prefs.province && prefs.city && prefs.district) {
            provEl.value = prefs.province; cityEl.value = prefs.city; distEl.value = prefs.district;
            addrHint.textContent = '使用上次填写的发货地代码；可直接修改';
          } else {
            addrHint.textContent = '未读取到商家发货地址，请手动填写省 / 市 / 区代码（如 110000 / 110100 / 110106）';
          }
        }
      } catch (e) {
        if (alive) addrHint.textContent = '商家地址读取失败，请手动填写省 / 市 / 区代码';
      }
    }

    /* -------- 图片管理 -------- */
    function renderCreateImages() {
      const wrap = $('#pcPreview');
      if (!wrap) return;
      wrap.innerHTML = imgTilesHtml(cImages, cJobs) +
        (cImages.length + cJobs.length < MAX_IMAGES ? imgAddTileHtml() : '');
      const cnt = $('#pcImgCount');
      if (cnt) cnt.textContent = imgCountText(cImages, cJobs);
    }
    function triggerCreateFilePick() {
      if (cImages.length + cJobs.length >= MAX_IMAGES) { Toast.error('商品图片最多 ' + MAX_IMAGES + ' 张'); return; }
      const input = $('#pcFile');
      if (!input) return;
      input.value = '';
      input.click();
    }
    function addCreateImageByUrl() {
      const input = $('#pcImgUrl');
      if (!input) return;
      const raw = String(input.value || '').trim();
      if (!raw) { input.focus(); return; }
      if (!/^https?:\/\/\S+$/i.test(raw)) { Toast.error('请输入以 http(s):// 开头的图片链接'); input.focus(); return; }
      if (cImages.indexOf(raw) !== -1) { Toast.error('该图片链接已添加过'); input.select(); return; }
      if (cImages.length + cJobs.length >= MAX_IMAGES) { Toast.error('商品图片最多 ' + MAX_IMAGES + ' 张'); return; }
      cImages.push(raw);
      input.value = '';
      dirty = true;
      renderCreateImages();
      Toast.success('已添加图片链接');
    }
    function handleCreatePickedFiles(files) {
      const room = MAX_IMAGES - cImages.length - cJobs.length;
      if (room <= 0) { Toast.error('商品图片最多 ' + MAX_IMAGES + ' 张'); return; }
      const imgs = files.filter(function (f) {
        return f && (/^image\//i.test(f.type || '') || /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(f.name || ''));
      });
      if (!imgs.length) { Toast.error('请选择图片文件（JPG / PNG / WebP 等）'); return; }
      let list = imgs;
      if (list.length > room) {
        Toast.error('最多 ' + MAX_IMAGES + ' 张，已保留前 ' + room + ' 张');
        list = list.slice(0, room);
      }
      list.forEach(queueCreateUpload);
    }
    function queueCreateUpload(file) {
      const job = { id: 'cj' + (++cUploadSeq), name: file.name || '图片', preview: '' };
      try { job.preview = URL.createObjectURL(file); } catch (e) {}
      cJobs.push(job);
      cUploading++;
      dirty = true;
      renderCreateImages();
      compressImage(file)
        .then(function (blob) { return uploadBlob(blob); })
        .then(function (url) {
          const i = cJobs.indexOf(job);
          if (i >= 0) cJobs.splice(i, 1);
          if (cImages.length < MAX_IMAGES) {
            cImages.push(url);
            dirty = true;
            if (alive) Toast.success('图片已上传');
          }
        })
        .catch(function (e) {
          const i = cJobs.indexOf(job);
          if (i >= 0) cJobs.splice(i, 1);
          if (alive) Toast.error('图片上传失败：' + ((e && e.message) || '未知错误'));
        })
        .then(function () {
          if (job.preview) { try { URL.revokeObjectURL(job.preview); } catch (e) {} }
          cUploading = Math.max(0, cUploading - 1);
          if (alive) renderCreateImages();
        });
    }

    /* -------- 提交创建 -------- */
    async function submitCreate(btn) {
      if (submitting) return;
      const fail = function (msg, el) {
        Toast.error(msg);
        if (el) {
          try { el.focus({ preventScroll: false }); } catch (e) { try { el.focus(); } catch (e2) {} }
          try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e3) {}
        }
      };
      if (cUploading > 0 || cJobs.length) return Toast.error('图片正在上传，请等待上传完成后再创建');
      if (submitting) return;

      const title = ($('#pcTitle').value || '').trim();
      const content = ($('#pcContent').value || '').trim();
      const itemBiz = parseInt(bizSel.value, 10);
      const spBiz = parseInt(spSel.value, 10);
      const stuff = parseInt($('#pcStuff').value, 10);
      const expressWay = parseInt(feeSel.value, 10);
      const outerId = ($('#pcOuterId').value || '').trim();
      const userName = ($('#pcShop').value || '').trim();
      const skuMode = modeSel.value;
      const images = cImages.slice();

      const tLen = weightedLen(title);
      if (!title) return fail('请填写商品标题', $('#pcTitle'));
      if (tLen > 60) return fail('商品标题过长（' + tLen + '/60 字符，1 个中文按 2 字符计）', $('#pcTitle'));
      const cLen = weightedLen(content);
      if (!content || cLen < 5) return fail('请填写商品描述（至少 5 个字符，1 个中文按 2 字符计）', $('#pcContent'));
      if (cLen > 5000) return fail('商品描述过长（' + cLen + '/5000 字符，1 个中文按 2 字符计）', $('#pcContent'));
      if (!selectedCat) return fail('请选择商品类目', catSel);
      if (!userName) return fail('请选择发布店铺（闲鱼会员名）', $('#pcShop'));
      if (outerId && weightedLen(outerId) > 64) return fail('商家编码最多 64 字符', $('#pcOuterId'));

      const province = parseInt(provEl.value, 10);
      const city = parseInt(cityEl.value, 10);
      const district = parseInt(distEl.value, 10);
      if (!province || !city || !district || province <= 0 || city <= 0 || district <= 0) {
        return fail('请填写完整的发货地省 / 市 / 区代码（数字，如 110000 / 110100 / 110106）', !province ? provEl : (!city ? cityEl : distEl));
      }

      let expressFee = 0;
      if (expressWay === 3) {
        const feeStr = ($('#pcExpressFee').value || '').trim();
        const feeNum = parseFloat(feeStr);
        if (feeStr === '' || !isFinite(feeNum) || feeNum < 0) return fail('请填写正确的运费金额（元）', $('#pcExpressFee'));
        expressFee = Math.round(feeNum * 100);
      }

      let price = 0, stock = 0, skuItems = null, origPrice = 0;
      const origStr = ($('#pcOrigPrice').value || '').trim();
      if (origStr !== '') {
        const op = parseFloat(origStr);
        if (!isFinite(op) || op < 0) return fail('原价填写有误', $('#pcOrigPrice'));
        origPrice = Math.round(op * 100);
        if (origPrice > 9999999900) return fail('原价超出范围', $('#pcOrigPrice'));
      }

      if (skuMode === 'single') {
        const pEl = $('#pcPrice'), sEl = $('#pcStock');
        const pStr = (pEl.value || '').trim();
        const pNum = parseFloat(pStr);
        if (pStr === '' || !isFinite(pNum) || Math.round(pNum * 100) < 1) return fail('请填写正确的售价（元，最低 0.01）', pEl);
        price = Math.round(pNum * 100);
        if (price > 9999999900) return fail('售价超出范围', pEl);
        const sStr = (sEl.value || '').trim();
        if (!/^\d+$/.test(sStr)) return fail('请填写库存（1 ~ 399960 的整数）', sEl);
        const sNum = parseInt(sStr, 10);
        if (sNum < 1 || sNum > 399960) return fail('库存需为 1 ~ 399960 的整数', sEl);
        stock = sNum;
      } else {
        const built = validateAndBuildSkus();
        if (built.error) return fail(built.error, built.el);
        skuItems = built.items;
        price = built.price;
        stock = built.stock;
      }

      if (!images.length) return fail('请至少上传或添加 1 张商品图片', $('#pcImgMgr'));
      if (images.length > MAX_IMAGES) return fail('商品图片最多 ' + MAX_IMAGES + ' 张', $('#pcImgMgr'));

      const channelPv = [];
      const pvSelects = U.$$('[data-pc-pv]', drawer.body);
      for (let i = 0; i < pvSelects.length; i++) {
        const sel = pvSelects[i];
        const prop = props[Number(sel.dataset.pcPv)];
        if (!prop) continue;
        if (!sel.value) {
          if (Number(prop.required) === 1) return fail('商品属性「' + (prop.property_name || '') + '」为必填，请选择', sel);
          continue;
        }
        const it = (prop.items || []).find(function (x) { return String(x.value_id) === String(sel.value); });
        if (!it) continue;
        channelPv.push({
          property_id: String(prop.property_id),
          property_name: String(prop.property_name || ''),
          value_id: String(it.value_id),
          value_name: String(it.value_name || '')
        });
      }

      const payload = {
        item_biz_type: itemBiz,
        sp_biz_type: spBiz,
        channel_cat_id: selectedCat.id,
        price: price,
        express_fee: expressFee,
        stock: stock,
        stuff_status: stuff,
        publish_shop: [{
          user_name: userName,
          province: province,
          city: city,
          district: district,
          title: title,
          content: content,
          images: images,
          express_way: expressWay
        }]
      };
      if (outerId) payload.outer_id = outerId;
      if (origPrice > 0) payload.original_price = origPrice;
      if (channelPv.length) payload.channel_pv = channelPv;
      if (skuItems) payload.sku_items = skuItems;

      submitting = true;
      const restore = UI.btnLoading(btn, '创建中…');
      try {
        const res = await Api.write('/api/open/product/create', payload);
        const newId = res && (res.product_id != null ? res.product_id : (res.data && res.data.product_id));
        const newStatus = res && (res.product_status != null ? res.product_status : (res.data && res.data.product_status));
        Toast.success('商品已创建' + (newId ? '（ID ' + newId + '）' : '') + (Number(newStatus) === 21 ? '，当前为待发布' : ''));
        saveCreatePrefs({
          item_biz_type: itemBiz, sp_biz_type: spBiz, stuff_status: stuff, express_way: expressWay,
          province: province, city: city, district: district
        });
        dirty = false;
        submitting = false;
        forceClose = true;
        drawer.close('created');
        U.Cache.delPrefix('list:products:');
        // 切到「待发布」并刷新，方便直接看到刚创建的商品
        state.statusFilter = Number(newStatus) === 21 ? 'pending' : 'all';
        state.keyword = '';
        const searchEl = state.root && state.root.querySelector('#pSearch');
        if (searchEl) searchEl.value = '';
        load({ page: 1, force: true });
      } catch (e) {
        submitting = false;
        restore();
        Toast.error('创建失败：' + Api.message(e));
      }
    }

    /* -------- 事件 -------- */
    drawer.foot.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'pc-cancel') { drawer.requestClose('cancel'); return; }
      if (btn.dataset.act === 'pc-submit') { submitCreate(btn); return; }
    });

    drawer.body.addEventListener('click', function (e) {
      if (e.target.closest('[data-act="pc-group-add"]')) { addSkuGroup(); return; }
      if (e.target.closest('[data-act="pc-group-del"]')) {
        const card = e.target.closest('[data-group]');
        if (card) removeSkuGroup(Number(card.getAttribute('data-group')));
        return;
      }
      if (e.target.closest('[data-act="pc-value-add"]')) {
        const card = e.target.closest('[data-group]');
        if (card) addSkuValue(Number(card.getAttribute('data-group')));
        return;
      }
      if (e.target.closest('[data-act="pc-value-del"]')) {
        const row = e.target.closest('[data-vrow]');
        if (row) {
          const parts = String(row.getAttribute('data-vrow') || '').split(':');
          removeSkuValue(Number(parts[0]), Number(parts[1]));
        }
        return;
      }
      if (e.target.closest('[data-act="pc-cat-reload"]')) { loadCategories(); return; }
      if (e.target.closest('[data-act="img-pick"]')) { triggerCreateFilePick(); return; }
      const del = e.target.closest('[data-del-img]');
      if (del) {
        const i = Number(del.dataset.delImg);
        if (i >= 0 && i < cImages.length) { cImages.splice(i, 1); dirty = true; renderCreateImages(); }
        return;
      }
      const mv = e.target.closest('[data-move-img]');
      if (mv) {
        const i = Number(mv.dataset.moveImg);
        const dir = Number(mv.dataset.dir) || 1;
        const j = i + dir;
        if (i >= 0 && j >= 0 && i < cImages.length && j < cImages.length) {
          const tmp = cImages[i]; cImages[i] = cImages[j]; cImages[j] = tmp;
          dirty = true;
          renderCreateImages();
        }
        return;
      }
      const thumb = e.target.closest('.img-edit-item:not(.is-uploading) img');
      if (thumb) {
        const cell = thumb.closest('.img-edit-item');
        const cells = U.$$('#pcPreview .img-edit-item:not(.is-uploading)', drawer.body);
        const idx = cells.indexOf(cell);
        if (idx >= 0) openLightbox(cImages, idx);
        return;
      }
      if (e.target.closest('[data-act="pc-img-link-toggle"]')) {
        const row = $('#pcLinkRow');
        if (row) { row.hidden = !row.hidden; if (!row.hidden) $('#pcImgUrl').focus(); }
        return;
      }
      if (e.target.closest('[data-act="pc-img-link-add"]')) { addCreateImageByUrl(); return; }
    });

    drawer.body.addEventListener('input', function (e) {
      const t = e.target;
      if (!t) return;
      if (t.id === 'pcTitle' || t.id === 'pcContent') updateCounts();
      if (t.id === 'pcCatSearch') { renderCatOptions(); scheduleAllCats(); return; }
      if (t.closest && t.closest('.pc-form')) dirty = true;
      if (!t.closest) return;
      const card = t.closest('[data-group]');
      if (card && skuGroupsEl && skuGroupsEl.contains(card)) {
        const g = Number(card.getAttribute('data-group'));
        const grp = skuGroups[g];
        if (grp) {
          if (t.matches('[data-g-name]')) { grp.name = t.value; syncComboLabels(); return; }
          const vrow = t.closest('[data-vrow]');
          if (vrow) {
            const v = Number(String(vrow.getAttribute('data-vrow') || '').split(':')[1]);
            const val = grp.values[v];
            if (val) {
              if (t.matches('[data-v-text]')) { val.val = t.value; syncComboLabels(); }
              else if (t.matches('[data-v-price]')) val.price = t.value;
              else if (t.matches('[data-v-stock]')) val.stock = t.value;
              else if (t.matches('[data-v-outer]')) val.outer = t.value;
            }
          }
        }
        return;
      }
      const crow = t.closest('[data-ck]');
      if (crow && comboListEl && comboListEl.contains(crow)) {
        const k = crow.getAttribute('data-ck');
        const cb = skuCombos[k] || (skuCombos[k] = { price: '', stock: '', outer: '' });
        if (t.matches('[data-c-price]')) cb.price = t.value;
        else if (t.matches('[data-c-stock]')) cb.stock = t.value;
        else if (t.matches('[data-c-outer]')) cb.outer = t.value;
      }
    });

    drawer.body.addEventListener('change', function (e) {
      const t = e.target;
      if (!t || !t.id) return;
      switch (t.id) {
        case 'pcBizType':
        case 'pcSpType':
          dirty = true;
          loadCategories();
          break;
        case 'pcCat': {
          if (!t.value) return;
          const idx = Number(String(t.value).replace(/^c/, ''));
          const h = catOptions[idx];
          if (!h) return;
          const curSp = parseInt(spSel.value, 10);
          const csp = parseInt(h.sp, 10);
          selectedCat = { id: h.cid, name: String(h.c.channel_cat_name || h.cid), sp: csp, spName: h.spName || '' };
          dirty = true;
          if (csp !== curSp) {
            // 全局搜索结果命中其他行业：自动切换「行业」，并用全量缓存重建当前行业类目
            catSeq++;
            clearTimeout(catAllTimer);
            spSel.value = String(csp);
            const rec = ALL_CATS_CACHE[String(parseInt(bizSel.value, 10))];
            if (rec && rec.state === 'ready' && rec.list && rec.list.length) {
              cats = rec.list.filter(function (x) { return parseInt(x.sp_biz_type, 10) === csp; });
            }
            if (!cats.length) cats = [h.c];
            pvSeq++;
            props = [];
            pvListEl.innerHTML = '';
            pvWrap.hidden = true;
            renderCatOptions();
            Toast.info('已自动切换行业为「' + (h.spName || csp) + '」');
          } else {
            renderCatOptions();
          }
          loadPv();
          break;
        }
        case 'pcSkuMode':
          dirty = true;
          syncSkuMode();
          if (modeSel.value === 'multi') {
            const first = skuGroupsEl.querySelector('[data-g-name]');
            if (first) { try { first.focus(); } catch (e) {} }
          }
          break;
        case 'pcExpressWay':
          dirty = true;
          syncExpressFee();
          break;
        case 'pcAddrPick':
          applyAddress(Number(t.value));
          dirty = true;
          break;
        case 'pcFile': {
          const files = Array.prototype.slice.call(t.files || []);
          t.value = '';
          if (files.length) handleCreatePickedFiles(files);
          break;
        }
        default:
          if (t.closest && t.closest('.pc-form')) dirty = true;
      }
    });

    drawer.body.addEventListener('keydown', function (e) {
      if (e.target && e.target.id === 'pcImgUrl' && e.key === 'Enter') {
        e.preventDefault();
        addCreateImageByUrl();
      }
    });

    /* -------- 初始化 -------- */
    renderCreateImages();
    updateCounts();
    syncExpressFee();
    loadCategories();
    loadShops();
    loadAddresses();
  }

  /* ================= 页面入口 ================= */
  function mount(root) {
    state.root = root;
    state.mounted = true;
    state.items = [];
    state.count = 0;
    state.ts = 0;
    state.loading = false;
    state.loaded = false;
    state.error = '';
    state.syncError = '';
    state.keyword = '';
    state.statusFilter = 'all';
    state.expandedSkuId = null;
    state.skuErr = {};
    state.skuFetching = {};
    state.thumbQueue = [];
    state.thumbActive = 0;
    state.thumbTried = {};
    state.pageSize = Number(Config.get().productPageSize) || 10;

    if (state.observer) { try { state.observer.disconnect(); } catch (e) {} state.observer = null; }
    if ('IntersectionObserver' in window) {
      state.observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            state.observer.unobserve(en.target);
            enqueueThumb(en.target.dataset.id);
          }
        });
      }, { rootMargin: '160px 0px' });
    }

    root.innerHTML = shellHtml();
    bindEvents(root);
    load({ page: state.page });
  }

  function bindEvents(root) {
    if (root._xgjProductsBound) return;
    root._xgjProductsBound = true;

    root.addEventListener('click', function (e) {
      const chip = e.target.closest('#pChips .chip');
      if (chip) { state.statusFilter = chip.dataset.filter; renderList(); return; }

      const actEl = e.target.closest('[data-act]');
      if (actEl && root.contains(actEl)) {
        const act = actEl.dataset.act;
        const id = actEl.dataset.id;
        if (act === 'refresh') { e.preventDefault(); refresh(); return; }
        if (act === 'create') { e.preventDefault(); openCreate(); return; }
        if (act === 'retry') { load({ page: state.page, force: true }); return; }
        if (act === 'clear-filter') {
          state.statusFilter = 'all'; state.keyword = '';
          const s = root.querySelector('#pSearch'); if (s) s.value = '';
          renderList(); return;
        }
        if (act === 'view') { openProduct(id); return; }
        if (act === 'pin') { togglePin(id); return; }
        if (act === 'sku') { toggleSku(id); return; }
        if (act === 'sku-close') { state.expandedSkuId = null; renderList(); return; }
        if (act === 'sku-retry') { delete state.skuErr[id]; if (state.expandedSkuId !== id) state.expandedSkuId = id; renderList(); return; }
        if (act === 'sku-save') { saveSku(id, actEl); return; }
        if (act === 'shelf') { setShelf(id, actEl.dataset.up === '1', actEl); return; }
      }
    });

    root.addEventListener('input', function (e) {
      if (e.target.id === 'pSearch') {
        state.keyword = e.target.value;
        renderList();
      }
    });

    root.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && e.target.id === 'pSearch') {
        e.target.value = ''; state.keyword = ''; renderList();
      }
    });

    UI.Pager.bind(root, function (p) {
      const totalPages = Math.max(1, Math.ceil((state.count || 0) / state.pageSize));
      if (p > totalPages) return;
      load({ page: p });
      const view = document.getElementById('view');
      if (view) view.scrollIntoView({ block: 'start' });
    });
  }

  function refresh() {
    return load({ page: state.page, force: Config.get().forceOnRefresh !== false });
  }

  function unmount() {
    state.mounted = false;
    state.reqSeq++;
    if (state.observer) { try { state.observer.disconnect(); } catch (e) {} state.observer = null; }
  }

  X.Pages = X.Pages || {};
  X.Pages.products = {
    title: '商品管理',
    subtitle: '商品上下架、改价改库存、多规格维护',
    mount: mount,
    unmount: unmount,
    refresh: refresh
  };
})(window.XGJ = window.XGJ || {});
