/* 商品管理：分页列表、状态筛选、置顶、懒加载缩略图、详情/编辑抽屉、规格就地改价改库存、上下架 */
(function (X) {
  'use strict';
  const U = X.U, UI = X.UI, Api = X.Api, Config = X.Config;
  const L = UI.Labels, Toast = X.Toast, Modal = X.Modal, Confirm = X.Confirm;

  const PIN_KEY = 'xgj:pins:v1';
  const DETAIL_TTL = 30 * 60 * 1000;
  const THUMB_CONCURRENCY = 2;
  const MAX_IMAGES = 9;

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
      let html = '';
      editImages.forEach(function (u, i) {
        html += '<div class="img-edit-item' + (i === 0 ? ' is-cover' : '') + '">' +
          '<img src="' + U.esc(U.imgUrl(u)) + '" loading="lazy" decoding="async" alt="" onerror="this.onerror=null;this.style.opacity=.25">' +
          (i === 0 ? '<span class="img-cover-tag">封面</span>' : '<span class="img-idx-tag">' + (i + 1) + '</span>') +
          '<button type="button" class="img-del" data-del-img="' + i + '" aria-label="删除第 ' + (i + 1) + ' 张图片">' + U.icon('x') + '</button>' +
          '<div class="img-moves">' +
            (i > 0 ? '<button type="button" class="img-move" data-move-img="' + i + '" data-dir="-1" aria-label="前移一张">' + U.icon('chevL') + '</button>' : '<span></span>') +
            (i < editImages.length - 1 ? '<button type="button" class="img-move" data-move-img="' + i + '" data-dir="1" aria-label="后移一张">' + U.icon('chevR') + '</button>' : '<span></span>') +
          '</div>' +
        '</div>';
      });
      uploadJobs.forEach(function (j) {
        html += '<div class="img-edit-item is-uploading" title="' + U.esc(j.name || '') + '">' +
          (j.preview ? '<img src="' + U.esc(j.preview) + '" alt="">' : '') +
          '<div class="img-up-mask"><span class="spinner"></span><span>上传中</span></div>' +
        '</div>';
      });
      if (editImages.length + uploadJobs.length < MAX_IMAGES) {
        html += '<button type="button" class="img-add-tile" data-act="img-pick" aria-label="上传图片">' + U.icon('plus') + '<span>上传图片</span></button>';
      }
      wrap.innerHTML = html;
      const cnt = drawer.body.querySelector('#peImgCount');
      if (cnt) cnt.textContent = uploadJobs.length
        ? (editImages.length + ' / ' + MAX_IMAGES + ' · 上传中 ' + uploadJobs.length)
        : (editImages.length + ' / ' + MAX_IMAGES);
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
