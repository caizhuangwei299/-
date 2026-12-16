/* 订单管理：状态筛选、订单号精确查询、本页关键词筛选、分页、行内展开详情 */
(function (X) {
  'use strict';
  const U = X.U, UI = X.UI, Api = X.Api, Config = X.Config;
  const L = UI.Labels;

  const SEARCH_PAGE_SIZE = 50;

  const state = {
    root: null,
    mounted: false,
    page: 1,
    pageSize: 20,
    status: '',
    keyword: '',
    orderNo: '',
    orders: [],
    count: 0,
    ts: 0,
    loading: false,
    error: '',
    syncError: '',
    reqSeq: 0,
    expanded: {},
    lastInput: ''
  };

  function cacheKey(page, pageSize) {
    if (state.orderNo) return 'list:orders:no:' + state.orderNo;
    return 'list:orders:' + page + ':' + pageSize + ':' + (state.status || 'all');
  }

  function shellHtml() {
    return '' +
      '<div class="toolbar">' +
        '<div class="toolbar-left">' +
          '<select class="select" id="oStatus" style="width:132px" aria-label="按订单状态筛选">' +
            '<option value="">全部状态</option>' +
            '<option value="11">待付款</option>' +
            '<option value="12">待发货</option>' +
            '<option value="21">已发货</option>' +
            '<option value="22">已完成</option>' +
            '<option value="23">已退款</option>' +
            '<option value="24">已关闭</option>' +
          '</select>' +
          '<div class="search-box">' + U.icon('search') +
            '<input class="input" id="oSearch" type="search" placeholder="订单号精确查 / 本页买家、标题" autocomplete="off" aria-label="搜索订单">' +
          '</div>' +
          '<button type="button" class="btn btn-primary" data-act="search">查询</button>' +
          '<button type="button" class="btn btn-ghost" id="oOrderNoChip" hidden></button>' +
        '</div>' +
        '<div class="toolbar-right">' +
          '<span class="toolbar-note" id="oNote"></span>' +
          '<button type="button" class="btn btn-ghost" data-act="refresh" title="强制回源刷新">' + U.icon('refresh') + '刷新</button>' +
        '</div>' +
      '</div>' +
      '<div id="oListArea"></div>';
  }

  async function load(opts) {
    opts = opts || {};
    const cfg = Config.get();
    const pageSize = state.orderNo ? SEARCH_PAGE_SIZE : (Number(cfg.orderPageSize) || 20);
    let page = state.orderNo ? 1 : (opts.page || state.page);
    if (pageSize !== state.pageSize && !opts.page && !state.orderNo) page = 1;
    state.pageSize = pageSize;
    state.page = page;
    const force = !!opts.force;
    const ttl = (Number(cfg.cacheTtlMin) || 5) * 60 * 1000;
    const key = cacheKey(page, pageSize);
    const seq = ++state.reqSeq;

    if (!force) {
      const cached = U.Cache.get(key);
      if (cached && cached.data) {
        applyOrders(cached.data, false);
        if (Date.now() - cached.ts < ttl) return;
        syncInBackground(key, page, pageSize, seq);
        return;
      }
    }

    state.loading = true;
    state.error = '';
    state.syncError = '';
    render();
    try {
      const data = await Api.read('/api/open/order/list', buildBody(page, pageSize), { force: force });
      if (seq !== state.reqSeq || !state.mounted) return;
      U.Cache.set(key, data);
      state.loading = false;
      applyOrders(data, true);
    } catch (e) {
      if (seq !== state.reqSeq || !state.mounted) return;
      state.loading = false;
      state.error = Api.message(e);
      render();
    }
  }

  function buildBody(page, pageSize) {
    if (state.orderNo) return { page_no: 1, page_size: pageSize, order_no: state.orderNo };
    const body = { page_no: page, page_size: pageSize };
    if (state.status) body.order_status = parseInt(state.status, 10);
    return body;
  }

  function syncInBackground(key, page, pageSize, seq) {
    Api.read('/api/open/order/list', buildBody(page, pageSize), {})
      .then(data => {
        if (seq !== state.reqSeq || !state.mounted) return;
        U.Cache.set(key, data);
        state.syncError = '';
        applyOrders(data, true);
      })
      .catch(e => {
        if (seq !== state.reqSeq || !state.mounted) return;
        state.syncError = Api.message(e);
        updateToolbar();
      });
  }

  function applyOrders(data, fromNetwork) {
    state.orders = (data && Array.isArray(data.list)) ? data.list : [];
    state.count = (data && typeof data.count === 'number') ? data.count : state.orders.length;
    state.ts = Date.now();
    state.error = '';
    if (!fromNetwork) state.loading = false;
    render();
  }

  function filteredOrders() {
    const kw = state.keyword.trim().toLowerCase();
    if (!kw) return state.orders;
    return state.orders.filter(o => {
      const g = o.goods || {};
      return [o.order_no, o.buyer_nick, g.title, g.sku_text].some(v => String(v || '').toLowerCase().indexOf(kw) !== -1);
    });
  }

  function updateToolbar() {
    if (!state.root) return;
    const note = state.root.querySelector('#oNote');
    const chip = state.root.querySelector('#oOrderNoChip');
    if (chip) {
      if (state.orderNo) { chip.hidden = false; chip.innerHTML = '订单号：' + U.esc(state.orderNo) + ' ' + U.icon('x'); }
      else chip.hidden = true;
    }
    if (note) {
      const kw = state.keyword.trim();
      if (state.loading && !state.orders.length) note.textContent = '';
      else if (state.loading) note.innerHTML = '<span class="spinner" style="width:11px;height:11px;border-width:2px;margin-right:4px"></span>正在同步最新数据…';
      else if (state.error && state.orders.length) note.innerHTML = '<span style="color:var(--red)">同步失败：' + U.esc(state.error) + '</span>';
      else if (state.syncError) note.innerHTML = '<span style="color:#b45309">后台同步失败：' + U.esc(state.syncError) + '</span>';
      else if (state.orderNo) note.innerHTML = '订单号查询结果 <b>' + state.orders.length + '</b> 条';
      else if (kw) note.innerHTML = '本页筛选：<b>' + filteredOrders().length + '</b> / ' + state.orders.length + ' 条';
      else note.innerHTML = '共 <b>' + state.count + '</b> 笔订单' + (state.ts ? ' · ' + U.time(Math.floor(state.ts / 1000)) : '');
    }
    const refreshBtn = state.root.querySelector('.toolbar [data-act="refresh"]');
    if (refreshBtn) refreshBtn.classList.toggle('is-loading', state.loading);
  }

  function kv(k, v, mono) {
    return '<div class="kv"><div class="kv-k">' + U.esc(k) + '</div><div class="kv-v' + (mono ? ' mono' : '') + '">' + (v == null || v === '' ? '-' : U.esc(v)) + '</div></div>';
  }

  function rowHtml(o) {
    const no = String(o.order_no || '');
    const g = o.goods || {};
    const img = U.imgUrl((g.images && g.images[0]) || g.image || o.image || '');
    const status = o.order_status;
    const amount = o.pay_amount != null ? o.pay_amount : o.total_amount;
    const time = o.order_time || o.create_time;
    const open = !!state.expanded[no];
    const qty = g.quantity != null ? g.quantity : 1;

    const refundInfo = (o.refund_status && o.refund_status !== 0)
      ? kv('退款状态', (L.refundStatus[o.refund_status] || ('状态 ' + o.refund_status))) +
        kv('退款金额', U.yuan(o.refund_amount)) +
        (o.refund_time ? kv('退款时间', U.time(o.refund_time)) : '')
      : '';

    return '' +
      '<article class="o-row' + (open ? ' is-open' : '') + '" data-no="' + U.esc(no) + '">' +
        '<div class="o-main">' +
          '<button type="button" class="o-thumb" data-act="toggle" data-no="' + U.esc(no) + '" aria-label="展开或收起订单详情">' +
            (img
              ? '<img src="' + U.esc(img) + '" alt="" loading="lazy" decoding="async" onerror="this.onerror=null;this.src=\'' + U.PLACEHOLDER_IMG + '\'">'
              : '<img src="' + U.PLACEHOLDER_IMG + '" alt="">') +
          '</button>' +
          '<div class="o-info">' +
            '<div class="o-title" title="' + U.esc(g.title || '未知商品') + '">' + U.esc(g.title || '未知商品') + '</div>' +
            '<div class="o-meta">' +
              '<span class="mono">订单号 ' + U.esc(no) + '</span>' +
              '<span>买家 ' + U.esc(o.buyer_nick || '-') + '</span>' +
              (g.sku_text ? '<span>' + U.esc(g.sku_text) + '</span>' : '') +
              '<span>' + U.timeShort(time) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="o-amount"><b>' + U.yuan(amount) + '</b><span>实付 · ×' + U.esc(qty) + '</span></div>' +
          UI.badge(L.orderStatus[status] || ('状态 ' + status), L.orderTone(status)) +
          '<button type="button" class="icon-btn o-toggle" data-act="toggle" data-no="' + U.esc(no) + '" aria-label="展开或收起订单详情" aria-expanded="' + (open ? 'true' : 'false') + '">' + U.icon('chevD') + '</button>' +
        '</div>' +
        '<div class="o-detail"' + (open ? '' : ' hidden') + '>' +
          kv('订单金额', U.yuan(o.total_amount)) +
          kv('实付金额', U.yuan(o.pay_amount != null ? o.pay_amount : o.total_amount)) +
          kv('运费', U.yuan(o.express_fee || 0)) +
          kv('支付流水号', o.pay_no || '-', true) +
          kv('下单时间', U.time(time)) +
          kv('支付时间', o.pay_time ? U.time(o.pay_time) : '-') +
          kv('发货时间', o.consign_time ? U.time(o.consign_time) : '-') +
          kv('成交时间', o.confirm_time ? U.time(o.confirm_time) : '-') +
          kv('快递公司', o.express_name || o.express_code || '-') +
          kv('快递单号', o.waybill_no || '-', true) +
          kv('商品单价', U.yuan(g.price)) +
          kv('商品 ID', g.product_id || '-', true) +
          kv('规格 ID', g.sku_id || '-', true) +
          (o.seller_remark ? kv('卖家备注', o.seller_remark) : '') +
          (o.cancel_reason ? kv('关闭原因', o.cancel_reason) : '') +
          (o.cancel_time ? kv('关闭时间', U.time(o.cancel_time)) : '') +
          refundInfo +
        '</div>' +
      '</article>';
  }

  function render() {
    if (!state.root) return;
    const area = state.root.querySelector('#oListArea');
    if (!area) return;
    updateToolbar();

    if (state.loading && !state.orders.length) { area.innerHTML = UI.Skeleton.rows(6); return; }
    if (state.error && !state.orders.length) { area.innerHTML = UI.errorBox(state.error, 'data-act="retry"'); return; }

    const list = filteredOrders();
    if (!list.length) {
      const hasCond = state.orderNo || state.status || state.keyword.trim();
      area.innerHTML = UI.empty('receipt', hasCond ? '没有符合条件的订单' : '暂无订单数据',
        hasCond ? '可以换个状态或清空搜索条件再试' : '新订单产生后会显示在这里',
        hasCond ? '<button type="button" class="btn btn-ghost btn-sm" data-act="clear">清空条件</button>' : '<button type="button" class="btn btn-primary btn-sm" data-act="refresh">' + U.icon('refresh') + '刷新看看</button>');
      return;
    }

    const pager = state.orderNo ? '' : UI.Pager.html({
      page: state.page,
      totalPages: Math.max(1, Math.ceil((state.count || 0) / state.pageSize)),
      total: state.count,
      unit: '笔订单'
    });
    area.innerHTML = '<div class="list" id="oList">' + list.map(rowHtml).join('') + '</div>' + pager;
  }

  function refresh() {
    return load({ page: state.page, force: Config.get().forceOnRefresh !== false });
  }

  function doSearch() {
    const input = state.root.querySelector('#oSearch');
    const raw = (input.value || '').trim();
    state.keyword = '';
    state.orderNo = '';
    if (raw) {
      if (/^\d{8,}$/.test(raw)) state.orderNo = raw;
      else state.keyword = raw;
    }
    if (state.orderNo) state.status = '';
    const sel = state.root.querySelector('#oStatus');
    if (sel) sel.value = state.status;
    load({ page: 1 });
  }

  function clearAll() {
    state.keyword = ''; state.orderNo = ''; state.status = ''; state.expanded = {};
    const input = state.root.querySelector('#oSearch'); if (input) input.value = '';
    const sel = state.root.querySelector('#oStatus'); if (sel) sel.value = '';
    load({ page: 1 });
  }

  function mount(root) {
    state.root = root;
    state.mounted = true;
    state.orders = [];
    state.count = 0;
    state.ts = 0;
    state.loading = false;
    state.error = '';
    state.syncError = '';
    state.keyword = '';
    state.orderNo = '';
    state.status = '';
    state.expanded = {};
    state.pageSize = Number(Config.get().orderPageSize) || 20;
    root.innerHTML = shellHtml();
    bindEvents(root);
    load({ page: state.page });
  }

  function bindEvents(root) {
    root.addEventListener('click', function (e) {
      const actEl = e.target.closest('[data-act]');
      if (actEl && root.contains(actEl)) {
        const act = actEl.dataset.act;
        if (act === 'refresh') { e.preventDefault(); refresh(); return; }
        if (act === 'search') { doSearch(); return; }
        if (act === 'retry') { load({ page: state.page, force: true }); return; }
        if (act === 'clear') { clearAll(); return; }
        if (act === 'toggle') {
          const no = actEl.dataset.no;
          if (state.expanded[no]) delete state.expanded[no];
          else state.expanded[no] = true;
          const row = root.querySelector('.o-row[data-no="' + no.replace(/["\\]/g, '\\$&') + '"]');
          if (row) {
            const open = !!state.expanded[no];
            row.classList.toggle('is-open', open);
            const det = row.querySelector('.o-detail');
            if (det) det.hidden = !open;
            U.$$('[data-act="toggle"]', row).forEach(b => { if (b.classList.contains('o-toggle')) b.setAttribute('aria-expanded', open ? 'true' : 'false'); });
          }
          return;
        }
      }
      const chip = e.target.closest('#oOrderNoChip');
      if (chip) { clearAll(); return; }
    });

    root.addEventListener('change', function (e) {
      if (e.target.id === 'oStatus') {
        state.status = e.target.value;
        state.orderNo = '';
        state.page = 1;
        load({ page: 1 });
      }
    });

    root.addEventListener('keydown', function (e) {
      if (e.target.id === 'oSearch' && e.key === 'Enter') { e.preventDefault(); doSearch(); }
    });

    UI.Pager.bind(root, function (p) {
      if (state.orderNo) return;
      const totalPages = Math.max(1, Math.ceil((state.count || 0) / state.pageSize));
      if (p > totalPages) return;
      load({ page: p });
      const view = document.getElementById('view');
      if (view) view.scrollIntoView({ block: 'start' });
    });
  }

  function unmount() {
    state.mounted = false;
    state.reqSeq++;
  }

  X.Pages = X.Pages || {};
  X.Pages.orders = {
    title: '订单管理',
    subtitle: '订单查询、状态筛选与详情查看',
    mount: mount,
    unmount: unmount,
    refresh: refresh
  };
})(window.XGJ = window.XGJ || {});
