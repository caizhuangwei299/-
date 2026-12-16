/* 售后管理：退款列表筛选、同意退款（含退货地址）、拒绝退款（原因来自接口）、退款详情 */
(function (X) {
  'use strict';
  const U = X.U, UI = X.UI, Api = X.Api, Config = X.Config;
  const L = UI.Labels, Toast = X.Toast, Modal = X.Modal;

  const ADDR_KEY = 'xgj:returnAddr:v1';

  const state = {
    root: null,
    mounted: false,
    page: 1,
    pageSize: 20,
    status: '',
    type: '',
    items: [],
    hasNext: false,
    ts: 0,
    loading: false,
    error: '',
    syncError: '',
    reqSeq: 0
  };

  function cacheKey(page) {
    return 'list:refunds:' + page + ':' + (state.status || 'all') + ':' + (state.type || 'all');
  }

  function shellHtml() {
    return '' +
      '<div class="filter-bar">' +
        '<div class="field sm"><label for="rStatus">退款状态</label>' +
          '<select class="select" id="rStatus">' +
            '<option value="">全部状态</option>' +
            '<option value="1">待商家处理</option>' +
            '<option value="8">待确认退货地址</option>' +
            '<option value="2">待买家退货</option>' +
            '<option value="3">待商家收货</option>' +
            '<option value="5">退款成功</option>' +
            '<option value="6">已拒绝退款</option>' +
            '<option value="4">退款关闭</option>' +
          '</select>' +
        '</div>' +
        '<div class="field sm"><label for="rType">退款类型</label>' +
          '<select class="select" id="rType">' +
            '<option value="">全部类型</option>' +
            '<option value="1">仅退款</option>' +
            '<option value="2">退货退款</option>' +
          '</select>' +
        '</div>' +
        '<div class="filter-actions">' +
          '<button type="button" class="btn btn-ghost" data-act="refresh" title="强制回源刷新最新售后单">' + U.icon('refresh') + '刷新</button>' +
        '</div>' +
      '</div>' +
      '<div class="toolbar" style="margin-bottom:10px"><div class="toolbar-left"><span class="toolbar-note" id="rNote"></span></div></div>' +
      '<div id="rListArea"></div>';
  }

  function buildBody(page) {
    const body = { page_no: page, page_size: state.pageSize };
    if (state.status) body.refund_status = parseInt(state.status, 10);
    if (state.type) body.refund_type = parseInt(state.type, 10);
    return body;
  }

  async function load(opts) {
    opts = opts || {};
    const cfg = Config.get();
    const page = opts.page || state.page;
    const force = !!opts.force;
    const ttl = (Number(cfg.cacheTtlMin) || 5) * 60 * 1000;
    state.page = page;
    const key = cacheKey(page);
    const seq = ++state.reqSeq;

    if (!force) {
      const cached = U.Cache.get(key);
      if (cached && cached.data) {
        applyData(cached.data, false);
        if (Date.now() - cached.ts < ttl) return;
        syncInBackground(key, page, seq);
        return;
      }
    }

    state.loading = true;
    state.error = '';
    state.syncError = '';
    render();
    try {
      const data = await Api.read('/api/open/trade/refund/list', buildBody(page), { force: force });
      if (seq !== state.reqSeq || !state.mounted) return;
      U.Cache.set(key, data);
      state.loading = false;
      applyData(data, true);
    } catch (e) {
      if (seq !== state.reqSeq || !state.mounted) return;
      state.loading = false;
      state.error = Api.message(e);
      render();
    }
  }

  function syncInBackground(key, page, seq) {
    Api.read('/api/open/trade/refund/list', buildBody(page), {})
      .then(data => {
        if (seq !== state.reqSeq || !state.mounted) return;
        U.Cache.set(key, data);
        state.syncError = '';
        applyData(data, true);
      })
      .catch(e => {
        if (seq !== state.reqSeq || !state.mounted) return;
        state.syncError = Api.message(e);
        updateToolbar();
      });
  }

  function applyData(data, fromNetwork) {
    state.items = (data && Array.isArray(data.list)) ? data.list : [];
    state.hasNext = !!(data && data.has_next_page);
    state.ts = Date.now();
    state.error = '';
    if (!fromNetwork) state.loading = false;
    render();
  }

  function updateToolbar() {
    if (!state.root) return;
    const note = state.root.querySelector('#rNote');
    if (!note) return;
    const filtered = state.status || state.type;
    if (state.loading && !state.items.length) note.textContent = '';
    else if (state.loading) note.innerHTML = '<span class="spinner" style="width:11px;height:11px;border-width:2px;margin-right:4px"></span>正在同步最新售后单…';
    else if (state.error && state.items.length) note.innerHTML = '<span style="color:var(--red)">同步失败：' + U.esc(state.error) + '</span>';
    else if (state.syncError) note.innerHTML = '<span style="color:#b45309">后台同步失败：' + U.esc(state.syncError) + '</span>';
    else note.innerHTML = '第 <b>' + state.page + '</b> 页 · 本页 <b>' + state.items.length + '</b> 条' + (filtered ? '（已筛选）' : '') + (state.ts ? ' · ' + U.time(Math.floor(state.ts / 1000)) : '');
    const refreshBtn = state.root.querySelector('.filter-bar [data-act="refresh"]');
    if (refreshBtn) refreshBtn.classList.toggle('is-loading', state.loading);
  }

  function rowHtml(item) {
    const status = item.refund_status;
    const canOperate = status === 1 || status === 8;
    const orderNo = String(item.order_no || '');
    return '' +
      '<article class="r-row">' +
        '<div class="r-main">' +
          '<div class="r-info">' +
            '<div class="r-top">' +
              '<span class="r-no mono">退款单 ' + U.esc(item.refund_no || '-') + '</span>' +
              UI.badge(L.refundStatus[status] || ('状态 ' + status), L.refundTone(status)) +
            '</div>' +
            '<div class="r-meta">' +
              '<span>订单号 <span class="mono">' + U.esc(orderNo) + '</span></span>' +
              '<span>类型 ' + U.esc(L.refundType[item.refund_type] || '-') + '</span>' +
              '<span>申请 ' + U.timeShort(item.apply_time) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="r-reason"><span class="r-label">退款原因</span><span class="r-reason-text" title="' + U.esc(item.refund_reason || '') + '">' + U.esc(item.refund_reason || '无') + '</span></div>' +
          '<div class="r-amount"><b>' + U.yuan(item.apply_amount) + '</b><span>申请金额</span></div>' +
        '</div>' +
        '<div class="r-actions">' +
          (canOperate ? '<button type="button" class="btn btn-green-soft btn-sm" data-act="agree" data-no="' + U.esc(orderNo) + '">' + U.icon('check') + '同意退款</button>' : '') +
          (canOperate ? '<button type="button" class="btn btn-danger-soft btn-sm" data-act="refuse" data-no="' + U.esc(orderNo) + '">' + U.icon('x') + '拒绝退款</button>' : '') +
          '<button type="button" class="btn btn-ghost btn-sm" data-act="detail" data-no="' + U.esc(orderNo) + '">' + U.icon('eye') + '查看详情</button>' +
        '</div>' +
      '</article>';
  }

  function render() {
    if (!state.root) return;
    const area = state.root.querySelector('#rListArea');
    if (!area) return;
    updateToolbar();
    if (state.loading && !state.items.length) { area.innerHTML = UI.Skeleton.rows(5); return; }
    if (state.error && !state.items.length) { area.innerHTML = UI.errorBox(state.error, 'data-act="retry"'); return; }

    if (!state.items.length) {
      const filtered = state.status || state.type;
      area.innerHTML = UI.empty('refund', filtered ? '当前条件下没有售后单' : '暂无售后订单',
        filtered ? '可以切换状态或类型筛选后再试' : '买家申请退款或退货后会显示在这里',
        filtered ? '<button type="button" class="btn btn-ghost btn-sm" data-act="clear">清空筛选</button>' : '<button type="button" class="btn btn-primary btn-sm" data-act="refresh">' + U.icon('refresh') + '刷新看看</button>');
      return;
    }
    const pager = UI.Pager.html({ page: state.page, totalPages: 0, hasNext: state.hasNext });
    area.innerHTML = '<div class="list" id="rList">' + state.items.map(rowHtml).join('') + '</div>' + pager;
  }

  function refresh() {
    return load({ page: state.page, force: Config.get().forceOnRefresh !== false });
  }

  function afterWrite(msg) {
    Toast.success(msg);
    U.Cache.delPrefix('list:refunds:');
    U.Cache.delPrefix('list:orders:');
    load({ page: state.page, force: true });
  }

  /* ================= 同意退款 ================= */
  function openAgree(item) {
    const isReturn = item.refund_type === 2;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(ADDR_KEY) || '{}') || {}; } catch (e) {}
    const esc = U.esc;
    const bodyHtml = '' +
      '<div class="info-grid" style="margin-bottom:12px">' +
        '<div class="info-item"><div class="label">订单号</div><div class="value mono">' + esc(item.order_no) + '</div></div>' +
        '<div class="info-item"><div class="label">申请金额</div><div class="value" style="color:var(--red)">' + U.yuan(item.apply_amount) + '</div></div>' +
        '<div class="info-item"><div class="label">退款类型</div><div class="value">' + esc(L.refundType[item.refund_type] || '-') + '</div></div>' +
        '<div class="info-item"><div class="label">退款原因</div><div class="value">' + esc(item.refund_reason || '-') + '</div></div>' +
      '</div>' +
      '<div class="notice warn">' + U.icon('alert') + '<span>点击确认后将同意该笔退款并退还款项给买家，操作不可撤销，请核对金额后再提交。</span></div>' +
      '<div class="form-grid" style="margin-top:12px">' +
        '<div class="field span-all"><label for="agExplain">退货说明（可选）</label>' +
          '<textarea class="textarea" id="agExplain" rows="2" placeholder="给买家的说明，可不填"></textarea></div>' +
      '</div>' +
      (isReturn
        ? '<div class="pd-section"><div class="pd-section-title">退货地址 <small>退货退款需填写，将提供给买家寄回</small></div>' +
            '<div class="form-grid cols-3">' +
              '<div class="field"><label for="agName">收货人<span class="req">*</span></label><input class="input" id="agName" type="text" value="' + esc(saved.name || '') + '" autocomplete="name"></div>' +
              '<div class="field"><label for="agMobile">手机号<span class="req">*</span></label><input class="input" id="agMobile" type="tel" inputmode="tel" value="' + esc(saved.mobile || '') + '"></div>' +
              '<div class="field"><label for="agProv">省份<span class="req">*</span></label><input class="input" id="agProv" type="text" value="' + esc(saved.prov_name || '') + '" placeholder="如 浙江省"></div>' +
              '<div class="field"><label for="agCity">城市<span class="req">*</span></label><input class="input" id="agCity" type="text" value="' + esc(saved.city_name || '') + '" placeholder="如 杭州市"></div>' +
              '<div class="field"><label for="agArea">区 / 县<span class="req">*</span></label><input class="input" id="agArea" type="text" value="' + esc(saved.area_name || '') + '" placeholder="如 西湖区"></div>' +
              '<div class="field span-2"><label for="agAddr">详细地址<span class="req">*</span></label><input class="input" id="agAddr" type="text" value="' + esc(saved.address || '') + '" placeholder="街道、门牌号等"></div>' +
            '</div>' +
          '</div>'
        : '') +
      '<div class="pd-section" id="agProgress" hidden>' +
        '<div class="sk-list"><div class="sk sk-line" style="width:40%"></div><div class="sk sk-line" style="width:70%"></div></div>' +
      '</div>';

    const modal = Modal.open({
      title: '同意退款',
      subtitle: '订单 ' + item.order_no,
      size: isReturn ? 'lg' : 'md',
      body: bodyHtml,
      footer:
        '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button type="button" class="btn btn-danger" data-act="confirm">' + U.icon('check') + '确认同意退款</button>',
      onMount: function (c) {
        c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));
        c.foot.querySelector('[data-act="confirm"]').addEventListener('click', async function () {
          const explain = (c.body.querySelector('#agExplain') ? c.body.querySelector('#agExplain').value.trim() : '');
          const payload = { order_no: String(item.order_no) };
          if (explain) payload.return_explain = explain;
          if (isReturn) {
            const addr = {
              name: c.body.querySelector('#agName').value.trim(),
              mobile: c.body.querySelector('#agMobile').value.trim(),
              prov_name: c.body.querySelector('#agProv').value.trim(),
              city_name: c.body.querySelector('#agCity').value.trim(),
              area_name: c.body.querySelector('#agArea').value.trim(),
              address: c.body.querySelector('#agAddr').value.trim()
            };
            const missing = Object.keys(addr).filter(k => !addr[k]);
            if (missing.length) {
              Toast.error('请完整填写退货地址（收货人、手机号、省、市、区、详细地址）');
              const first = c.body.querySelector('#' + ({ name: 'agName', mobile: 'agMobile', prov_name: 'agProv', city_name: 'agCity', area_name: 'agArea', address: 'agAddr' })[missing[0]]);
              if (first) first.focus();
              return;
            }
            payload.return_address = addr;
            try { localStorage.setItem(ADDR_KEY, JSON.stringify(addr)); } catch (e) {}
          }
          const btn = this;
          c.setBusy(true);
          btn.innerHTML = '<span class="spinner"></span>提交中…';
          try {
            await Api.write('/api/open/trade/refund/operate/agree', payload);
            c.setBusy(false);
            c.close('done');
            afterWrite('已同意退款');
          } catch (e) {
            c.setBusy(false);
            btn.innerHTML = U.icon('check') + '确认同意退款';
            Toast.error('同意退款失败：' + Api.message(e));
          }
        });
      }
    });
    return modal;
  }

  /* ================= 拒绝退款 ================= */
  function openRefuse(item) {
    const esc = U.esc;
    const bodyHtml = '' +
      '<div class="info-grid" style="margin-bottom:12px">' +
        '<div class="info-item"><div class="label">订单号</div><div class="value mono">' + esc(item.order_no) + '</div></div>' +
        '<div class="info-item"><div class="label">申请金额</div><div class="value" style="color:var(--red)">' + U.yuan(item.apply_amount) + '</div></div>' +
        '<div class="info-item"><div class="label">退款类型</div><div class="value">' + esc(L.refundType[item.refund_type] || '-') + '</div></div>' +
        '<div class="info-item"><div class="label">退款原因</div><div class="value">' + esc(item.refund_reason || '-') + '</div></div>' +
      '</div>' +
      '<div class="form-grid">' +
        '<div class="field span-all"><label for="rfReason">拒绝原因<span class="req">*</span></label>' +
          '<select class="select" id="rfReason" disabled><option value="">正在获取拒绝原因…</option></select>' +
          '<span class="field-hint" id="rfReasonHint">原因列表来自闲管家接口，按订单返回</span></div>' +
        '<div class="field span-all"><label for="rfExplain">拒绝说明（可选）</label>' +
          '<textarea class="textarea" id="rfExplain" rows="3" placeholder="补充说明，帮助买家理解拒绝原因"></textarea></div>' +
      '</div>';

    Modal.open({
      title: '拒绝退款',
      subtitle: '订单 ' + item.order_no,
      size: 'md',
      body: bodyHtml,
      footer:
        '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button type="button" class="btn btn-danger" data-act="confirm" disabled>' + U.icon('x') + '确认拒绝退款</button>',
      onMount: function (c) {
        const sel = c.body.querySelector('#rfReason');
        const hint = c.body.querySelector('#rfReasonHint');
        const confirmBtn = c.foot.querySelector('[data-act="confirm"]');
        c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));

        Api.read('/api/open/trade/refund/refused/reason', { order_no: String(item.order_no) }, {})
          .then(data => {
            const reasons = (data && Array.isArray(data.refuse_reason)) ? data.refuse_reason : [];
            if (!reasons.length) {
              sel.innerHTML = '<option value="">接口未返回拒绝原因</option>';
              hint.textContent = '未获取到可选原因，暂时无法提交拒绝，请稍后重试。';
              return;
            }
            sel.innerHTML = '<option value="">请选择拒绝原因</option>' + reasons.map(r => '<option value="' + U.esc(r) + '">' + U.esc(r) + '</option>').join('');
            sel.disabled = false;
            hint.textContent = '共 ' + reasons.length + ' 个可选原因';
          })
          .catch(e => {
            sel.innerHTML = '<option value="">获取拒绝原因失败</option>';
            hint.textContent = '失败原因：' + Api.message(e);
            Toast.error('获取拒绝原因失败：' + Api.message(e));
          });

        sel.addEventListener('change', () => { confirmBtn.disabled = !sel.value; });
        confirmBtn.addEventListener('click', async function () {
          if (!sel.value) { Toast.error('请选择拒绝原因'); sel.focus(); return; }
          const explain = c.body.querySelector('#rfExplain').value.trim();
          const payload = { order_no: String(item.order_no), refuse_reason: sel.value };
          if (explain) payload.refuse_explain = explain;
          c.setBusy(true);
          this.innerHTML = '<span class="spinner"></span>提交中…';
          try {
            await Api.write('/api/open/trade/refund/operate/refused', payload);
            c.setBusy(false);
            c.close('done');
            afterWrite('已拒绝退款');
          } catch (e) {
            c.setBusy(false);
            confirmBtn.disabled = false;
            this.innerHTML = U.icon('x') + '确认拒绝退款';
            Toast.error('拒绝退款失败：' + Api.message(e));
          }
        });
      }
    });
  }

  /* ================= 退款详情 ================= */
  function openDetail(item) {
    const esc = U.esc;
    const modal = Modal.open({
      title: '售后详情',
      subtitle: '订单 ' + item.order_no,
      size: 'md',
      body: '<div class="boot-loading"><span class="spinner"></span><span>正在加载退款详情…</span></div>',
      footer: '<button type="button" class="btn btn-ghost" data-act="close">关闭</button>',
      onMount: function (c) {
        c.foot.querySelector('[data-act="close"]').addEventListener('click', () => c.requestClose('close'));
        Api.read('/api/open/trade/refund/detail', { order_no: String(item.order_no) }, {})
          .then(d => {
            if (!d) throw new Error('接口未返回详情数据');
            const nick = d.buyer_nick || d.buyer_name || d.nick || '';
            c.setBody('' +
              '<div class="info-grid">' +
                '<div class="info-item"><div class="label">退款单号</div><div class="value mono">' + esc(d.refund_no || '-') + '</div></div>' +
                '<div class="info-item"><div class="label">订单号</div><div class="value mono">' + esc(d.order_no || item.order_no || '-') + '</div></div>' +
                '<div class="info-item"><div class="label">买家昵称</div><div class="value" id="rdBuyerNick">' + esc(nick || '查询中…') + '</div></div>' +
                '<div class="info-item"><div class="label">退款原因</div><div class="value">' + esc(d.refund_reason || '无') + '</div></div>' +
                '<div class="info-item"><div class="label">退款状态</div><div class="value" style="color:var(--brand-600)">' + esc(L.refundStatus[d.refund_status] || ('状态 ' + d.refund_status)) + '</div></div>' +
                '<div class="info-item"><div class="label">退款类型</div><div class="value">' + esc(L.refundType[d.refund_type] || '-') + '</div></div>' +
                '<div class="info-item"><div class="label">商品状态</div><div class="value">' + esc(L.goodsStatus[d.goods_status] || '-') + '</div></div>' +
                '<div class="info-item"><div class="label">当前申请金额</div><div class="value" style="color:var(--red)">' + U.yuan(d.apply_amount) + '</div></div>' +
                '<div class="info-item"><div class="label">已退款总金额</div><div class="value">' + U.yuan(d.refund_amount) + '</div></div>' +
                '<div class="info-item"><div class="label">申请时间</div><div class="value">' + U.time(d.apply_time) + '</div></div>' +
                '<div class="info-item"><div class="label">退款时间</div><div class="value">' + (d.refund_time ? U.time(d.refund_time) : '-') + '</div></div>' +
                '<div class="info-item"><div class="label">退货快递单号</div><div class="value mono">' + esc(d.waybill_no || '-') + '</div></div>' +
                '<div class="info-item"><div class="label">快递公司</div><div class="value">' + esc(d.express_code || '-') + '</div></div>' +
              '</div>');
            if (!nick) {
              Api.read('/api/open/order/list', { page_no: 1, page_size: 50, order_no: String(d.order_no || item.order_no) }, {})
                .then(res => {
                  const found = (res && res.list || []).find(o => String(o.order_no) === String(d.order_no || item.order_no));
                  const el = c.body.querySelector('#rdBuyerNick');
                  if (el) el.textContent = (found && found.buyer_nick) || '未获取到';
                })
                .catch(() => {
                  const el = c.body.querySelector('#rdBuyerNick');
                  if (el) el.textContent = '获取失败';
                });
            }
          })
          .catch(e => {
            c.setBody(UI.errorBox(Api.message(e)));
          });
      }
    });
    return modal;
  }

  function findItem(orderNo) {
    return state.items.find(it => String(it.order_no) === String(orderNo));
  }

  function mount(root) {
    state.root = root;
    state.mounted = true;
    state.page = 1;
    state.items = [];
    state.hasNext = false;
    state.ts = 0;
    state.loading = false;
    state.error = '';
    state.syncError = '';
    state.status = '';
    state.type = '';
    root.innerHTML = shellHtml();
    bindEvents(root);
    load({ page: 1 });
  }

  function bindEvents(root) {
    root.addEventListener('click', function (e) {
      const actEl = e.target.closest('[data-act]');
      if (!actEl || !root.contains(actEl)) return;
      const act = actEl.dataset.act;
      const orderNo = actEl.dataset.no;
      if (act === 'refresh') { e.preventDefault(); refresh(); return; }
      if (act === 'retry') { load({ page: state.page, force: true }); return; }
      if (act === 'clear') {
        state.status = ''; state.type = '';
        const s = root.querySelector('#rStatus'); if (s) s.value = '';
        const t = root.querySelector('#rType'); if (t) t.value = '';
        load({ page: 1 });
        return;
      }
      if (act === 'agree') { const it = findItem(orderNo); if (it) openAgree(it); return; }
      if (act === 'refuse') { const it = findItem(orderNo); if (it) openRefuse(it); return; }
      if (act === 'detail') { const it = findItem(orderNo); if (it) openDetail(it); return; }
    });

    root.addEventListener('change', function (e) {
      if (e.target.id === 'rStatus') { state.status = e.target.value; load({ page: 1 }); }
      else if (e.target.id === 'rType') { state.type = e.target.value; load({ page: 1 }); }
    });

    UI.Pager.bind(root, function (p) {
      if (p < 1) return;
      if (p > state.page && !state.hasNext) return;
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
  X.Pages.refunds = {
    title: '售后管理',
    subtitle: '退款 / 退货申请处理与进度跟踪',
    mount: mount,
    unmount: unmount,
    refresh: refresh
  };
})(window.XGJ = window.XGJ || {});
