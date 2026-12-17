/* 卡密管理：卡种列表（筛选/分页）、卡种详情、添加卡密库存、编辑/删除卡种、卡密分类增删改 */
(function (X) {
  'use strict';
  const U = X.U, UI = X.UI, Api = X.Api, Config = X.Config;
  const L = UI.Labels, Toast = X.Toast, Modal = X.Modal, Confirm = X.Confirm;

  const state = {
    root: null,
    mounted: false,
    tab: 'kind',
    /* 卡种 */
    page: 1,
    pageSize: 20,
    name: '',
    type: '',
    category: '',
    items: [],
    count: 0,
    ts: 0,
    loading: false,
    error: '',
    syncError: '',
    reqSeq: 0,
    /* 分类 */
    cats: [],
    catsTs: 0,
    catsLoading: false,
    catsError: '',
    catsReqSeq: 0
  };

  function kindKey(page) {
    return 'list:kami:' + page + ':' + state.pageSize + ':' + (state.name || '-') + ':' + (state.type || '-') + ':' + (state.category || '-');
  }
  const CAT_KEY = 'list:kamiCats';

  function shellHtml() {
    return '' +
      '<div class="toolbar">' +
        '<div class="toolbar-left">' +
          '<div class="seg" role="tablist" aria-label="卡密视图切换">' +
            '<button type="button" class="seg-btn is-active" data-tab="kind" role="tab">卡种</button>' +
            '<button type="button" class="seg-btn" data-tab="category" role="tab">卡密分类</button>' +
          '</div>' +
        '</div>' +
        '<div class="toolbar-right">' +
          '<span class="toolbar-note" id="kNote"></span>' +
          '<button type="button" class="btn btn-primary" data-act="kind-new">' + U.icon('plus') + '新建卡种</button>' +
          '<button type="button" class="btn btn-ghost" data-act="toggle-filter" title="展开或收起筛选栏">' + U.icon('filter') + '筛选</button>' +
          '<button type="button" class="btn btn-ghost" data-act="refresh" title="强制回源刷新">' + U.icon('refresh') + '刷新</button>' +
        '</div>' +
      '</div>' +

      '<div id="kKindPane">' +
        '<div class="filter-bar" id="kFilterBar" hidden>' +
          '<div class="field grow"><label for="kName">卡种名称</label><input class="input" id="kName" type="search" placeholder="按名称筛选" autocomplete="off"></div>' +
          '<div class="field sm"><label for="kType">卡种类型</label><select class="select" id="kType"><option value="">全部</option><option value="1">唯一卡</option><option value="2">图片</option></select></div>' +
          '<div class="field sm"><label for="kCat">分类 ID</label><input class="input" id="kCat" type="number" inputmode="numeric" placeholder="如 12"></div>' +
          '<div class="filter-actions">' +
            '<button type="button" class="btn btn-ghost" data-act="kind-reset">重置</button>' +
            '<button type="button" class="btn btn-primary" data-act="kind-search">搜索</button>' +
          '</div>' +
        '</div>' +
        '<div id="kListArea"></div>' +
      '</div>' +

      '<div id="kCatPane" hidden>' +
        '<div class="toolbar" style="margin-bottom:10px">' +
          '<div class="toolbar-left"><span class="toolbar-note" id="cNote"></span></div>' +
          '<div class="toolbar-right"><button type="button" class="btn btn-primary" data-act="cat-new">' + U.icon('plus') + '新建分类</button></div>' +
        '</div>' +
        '<div id="cListArea"></div>' +
      '</div>';
  }

  /* ================= 卡种列表 ================= */
  async function loadKinds(opts) {
    opts = opts || {};
    const cfg = Config.get();
    const pageSize = Number(cfg.kamiPageSize) || 20;
    let page = opts.page || state.page;
    if (pageSize !== state.pageSize && !opts.page) page = 1;
    state.pageSize = pageSize;
    state.page = page;
    const force = !!opts.force;
    const ttl = (Number(cfg.cacheTtlMin) || 5) * 60 * 1000;
    const key = kindKey(page);
    const seq = ++state.reqSeq;

    if (!force) {
      const cached = U.Cache.get(key);
      if (cached && cached.data) {
        applyKinds(cached.data, false);
        if (Date.now() - cached.ts < ttl) return;
        syncKindsInBackground(key, page, seq);
        return;
      }
    }
    state.loading = true;
    state.error = '';
    state.syncError = '';
    if (state.tab === 'kind') renderKinds();
    try {
      const data = await Api.read('/api/open/kami/kind/list', kindBody(page), { force: force });
      if (seq !== state.reqSeq || !state.mounted) return;
      U.Cache.set(key, data);
      state.loading = false;
      applyKinds(data, true);
    } catch (e) {
      if (seq !== state.reqSeq || !state.mounted) return;
      state.loading = false;
      state.error = Api.message(e);
      if (state.tab === 'kind') renderKinds();
    }
  }

  function kindBody(page) {
    const body = { page_no: page, page_size: state.pageSize };
    if (state.name.trim()) body.kind_name = state.name.trim();
    if (state.type) body.kind_type = parseInt(state.type, 10);
    if (state.category.trim()) body.kind_category = parseInt(state.category, 10);
    return body;
  }

  function syncKindsInBackground(key, page, seq) {
    Api.read('/api/open/kami/kind/list', kindBody(page), {})
      .then(data => {
        if (seq !== state.reqSeq || !state.mounted) return;
        U.Cache.set(key, data);
        state.syncError = '';
        applyKinds(data, true);
      })
      .catch(e => {
        if (seq !== state.reqSeq || !state.mounted) return;
        state.syncError = Api.message(e);
        updateNote();
      });
  }

  function applyKinds(data, fromNetwork) {
    state.items = (data && Array.isArray(data.list)) ? data.list : [];
    state.count = (data && typeof data.count === 'number') ? data.count : state.items.length;
    state.ts = Date.now();
    state.error = '';
    if (!fromNetwork) state.loading = false;
    if (state.tab === 'kind') renderKinds();
  }

  function kindRowHtml(k) {
    const id = String(k.kind_id);
    const stockZero = Number(k.stock) <= 0;
    return '' +
      '<article class="k-row" data-id="' + U.esc(id) + '">' +
        '<div class="k-info">' +
          '<div class="k-name"><span>' + U.esc(k.kind_name || '未命名卡种') + '</span>' +
            UI.badge(L.kindType[k.kind_type] || ('类型 ' + k.kind_type), k.kind_type === 2 ? 'violet' : 'blue') +
            (k.kind_alias ? '<span class="alias">别名：' + U.esc(k.kind_alias) + '</span>' : '') +
          '</div>' +
          '<div class="k-meta">' +
            '<span class="mono">ID ' + U.esc(id) + '</span>' +
            '<span>分类 ' + U.esc(k.kind_category_name || (k.kind_category ? ('ID ' + k.kind_category) : '未分类')) + '</span>' +
            '<span>修改 ' + U.esc(k.modify_time || k.create_time || '-') + '</span>' +
            (Number(k.stock_warning) > 0 ? '<span>预警 ' + U.esc(k.stock_warning) + '</span>' : '') +
          '</div>' +
        '</div>' +
        '<div class="k-stat"><b class="' + (stockZero ? 'is-zero' : '') + '">' + U.esc(k.stock != null ? k.stock : '-') + '</b><span>库存' + (k.total_stock != null ? ' / 总 ' + U.esc(k.total_stock) : '') + '</span></div>' +
        '<div class="k-stat"><b>' + U.esc(k.sold != null ? k.sold : 0) + '</b><span>已售</span></div>' +
        '<div class="k-stat"><b>' + U.yuanText(k.cost) + '</b><span>成本</span></div>' +
        '<div class="k-actions">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-act="k-info" data-id="' + U.esc(id) + '">' + U.icon('eye') + '详情</button>' +
          '<button type="button" class="btn btn-soft btn-sm" data-act="k-stock" data-id="' + U.esc(id) + '">' + U.icon('plus') + '库存</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-act="k-edit" data-id="' + U.esc(id) + '">' + U.icon('edit') + '编辑</button>' +
          '<button type="button" class="btn btn-danger-soft btn-sm" data-act="k-del" data-id="' + U.esc(id) + '">删除</button>' +
        '</div>' +
      '</article>';
  }

  function renderKinds() {
    if (!state.root) return;
    const area = state.root.querySelector('#kListArea');
    if (!area) return;
    updateNote();
    if (state.loading && !state.items.length) { area.innerHTML = UI.Skeleton.rows(6); return; }
    if (state.error && !state.items.length) { area.innerHTML = UI.errorBox(state.error, 'data-act="retry"'); return; }
    if (!state.items.length) {
      const filtered = state.name.trim() || state.type || state.category.trim();
      area.innerHTML = UI.empty('ticket', filtered ? '没有符合条件的卡种' : '暂无卡种数据',
        filtered ? '可以点击「重置」清空筛选条件后再试' : '添加卡密库存前需要先在闲管家里创建卡种',
        filtered ? '<button type="button" class="btn btn-ghost btn-sm" data-act="kind-reset">重置筛选</button>' : '');
      return;
    }
    const pager = UI.Pager.html({
      page: state.page,
      totalPages: Math.max(1, Math.ceil((state.count || 0) / state.pageSize)),
      total: state.count,
      unit: '个卡种'
    });
    area.innerHTML = '<div class="list" id="kList">' + state.items.map(kindRowHtml).join('') + '</div>' + pager;
  }

  function updateNote() {
    if (!state.root) return;
    const note = state.root.querySelector('#kNote');
    const refreshBtn = state.root.querySelector('.toolbar [data-act="refresh"]');
    if (state.tab === 'kind') {
      if (note) {
        const filtered = state.name.trim() || state.type || state.category.trim();
        if (state.loading && !state.items.length) note.textContent = '';
        else if (state.loading) note.innerHTML = '<span class="spinner" style="width:11px;height:11px;border-width:2px;margin-right:4px"></span>正在同步卡种数据…';
        else if (state.error && state.items.length) note.innerHTML = '<span style="color:var(--red)">同步失败：' + U.esc(state.error) + '</span>';
        else if (state.syncError) note.innerHTML = '<span style="color:#b45309">后台同步失败：' + U.esc(state.syncError) + '</span>';
        else note.innerHTML = '共 <b>' + state.count + '</b> 个卡种' + (filtered ? '（已筛选）' : '') + (state.ts ? ' · ' + U.time(Math.floor(state.ts / 1000)) : '');
      }
      if (refreshBtn) refreshBtn.classList.toggle('is-loading', state.loading);
    } else {
      if (note) {
        if (state.catsLoading && !state.cats.length) note.textContent = '';
        else if (state.catsLoading) note.innerHTML = '<span class="spinner" style="width:11px;height:11px;border-width:2px;margin-right:4px"></span>正在同步分类…';
        else if (state.catsError && state.cats.length) note.innerHTML = '<span style="color:var(--red)">同步失败：' + U.esc(state.catsError) + '</span>';
        else note.innerHTML = '共 <b>' + state.cats.length + '</b> 个分类';
      }
      if (refreshBtn) refreshBtn.classList.toggle('is-loading', state.catsLoading);
    }
  }

  /* ================= 分类 ================= */
  async function loadCats(force) {
    const cfg = Config.get();
    const ttl = (Number(cfg.cacheTtlMin) || 5) * 60 * 1000;
    const seq = ++state.catsReqSeq;
    if (!force) {
      const cached = U.Cache.get(CAT_KEY);
      if (cached && cached.data) {
        state.cats = cached.data.list || [];
        state.catsTs = cached.ts;
        state.catsError = '';
        state.catsLoading = false;
        if (state.tab === 'category') renderCats();
        if (Date.now() - cached.ts < ttl) return;
      }
    }
    state.catsLoading = true;
    state.catsError = '';
    if (state.tab === 'category') renderCats();
    try {
      const data = await Api.read('/api/open/kami/category/list', {}, { force: !!force });
      if (seq !== state.catsReqSeq || !state.mounted) return;
      U.Cache.set(CAT_KEY, data);
      state.cats = (data && data.list) || [];
      state.catsTs = Date.now();
      state.catsLoading = false;
      if (state.tab === 'category') renderCats();
    } catch (e) {
      if (seq !== state.catsReqSeq || !state.mounted) return;
      state.catsLoading = false;
      state.catsError = Api.message(e);
      if (state.tab === 'category') renderCats();
    }
  }

  function catRowHtml(c) {
    const id = String(c.category_id);
    return '' +
      '<article class="c-row" data-id="' + U.esc(id) + '">' +
        '<div class="c-info">' +
          '<div class="c-name">' + U.esc(c.category_name || '未命名分类') + '</div>' +
          '<div class="c-remark">' + U.esc(c.remark || '（无备注）') + '</div>' +
          '<div class="c-meta"><span class="mono">分类 ID ' + U.esc(id) + '</span><span>创建 ' + U.esc(c.create_time || '-') + '</span></div>' +
        '</div>' +
        '<div class="c-actions">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-act="cat-edit" data-id="' + U.esc(id) + '">' + U.icon('edit') + '编辑</button>' +
          '<button type="button" class="btn btn-danger-soft btn-sm" data-act="cat-del" data-id="' + U.esc(id) + '">删除</button>' +
        '</div>' +
      '</article>';
  }

  function renderCats() {
    if (!state.root) return;
    const area = state.root.querySelector('#cListArea');
    if (!area) return;
    updateNote();
    if (state.catsLoading && !state.cats.length) { area.innerHTML = UI.Skeleton.rows(4); return; }
    if (state.catsError && !state.cats.length) { area.innerHTML = UI.errorBox(state.catsError, 'data-act="retry"'); return; }
    if (!state.cats.length) {
      area.innerHTML = UI.empty('layers', '还没有卡密分类', '分类用于给卡种分组，点击「新建分类」添加第一个分类',
        '<button type="button" class="btn btn-primary btn-sm" data-act="cat-new">' + U.icon('plus') + '新建分类</button>');
      return;
    }
    area.innerHTML = '<div class="list" id="cList">' + state.cats.map(catRowHtml).join('') + '</div>';
  }

  function openCatModal(cat) {
    const isEdit = !!cat;
    Modal.open({
      title: isEdit ? '编辑卡密分类' : '新建卡密分类',
      subtitle: isEdit ? '分类 ID ' + cat.category_id : '',
      size: 'sm',
      body:
        '<div class="form-grid" style="grid-template-columns:1fr">' +
          '<div class="field"><label for="catName">分类名称<span class="req">*</span></label>' +
            '<input class="input" id="catName" type="text" maxlength="20" value="' + U.esc(isEdit ? cat.category_name || '' : '') + '" placeholder="例如：游戏加速器"></div>' +
          '<div class="field"><label for="catRemark">备注<span class="req">*</span></label>' +
            '<textarea class="textarea" id="catRemark" maxlength="50" rows="3" placeholder="备注说明">' + U.esc(isEdit ? cat.remark || '' : '') + '</textarea></div>' +
        '</div>',
      footer:
        '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="save">' + U.icon('check') + '保存</button>',
      onMount: function (c) {
        c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));
        const saveBtn = c.foot.querySelector('[data-act="save"]');
        saveBtn.addEventListener('click', async function () {
          const name = c.body.querySelector('#catName').value.trim();
          const remark = c.body.querySelector('#catRemark').value.trim();
          if (!name) { Toast.error('请填写分类名称'); c.body.querySelector('#catName').focus(); return; }
          if (!remark) { Toast.error('请填写备注'); c.body.querySelector('#catRemark').focus(); return; }
          const payload = isEdit
            ? { category_id: Number(cat.category_id), category_name: name, remark: remark }
            : { category_name: name, remark: remark };
          c.setBusy(true);
          this.innerHTML = '<span class="spinner"></span>保存中…';
          try {
            await Api.write(isEdit ? '/api/open/kami/category/edit' : '/api/open/kami/category/create', payload);
            c.setBusy(false);
            c.close('done');
            Toast.success(isEdit ? '分类已更新' : '分类已创建');
            U.Cache.delPrefix('list:kami');
            state.page = 1;
            await loadCats(true);
            if (state.items.length) loadKinds({ page: state.page, force: true });
          } catch (e) {
            c.setBusy(false);
            this.innerHTML = U.icon('check') + '保存';
            Toast.error('保存失败：' + Api.message(e));
          }
        });
      }
    });
  }

  /* ================= 卡种详情 ================= */
  function openKindInfo(kind) {
    const modal = Modal.open({
      title: '卡种详情',
      subtitle: kind.kind_name || ('ID ' + kind.kind_id),
      size: 'md',
      body: '<div class="boot-loading"><span class="spinner"></span><span>正在读取卡种详情…</span></div>',
      footer: '<button type="button" class="btn btn-ghost" data-act="close">关闭</button>',
      onMount: function (c) {
        c.foot.querySelector('[data-act="close"]').addEventListener('click', () => c.requestClose('close'));
        Api.read('/api/open/kami/kind/info', { kind_id: Number(kind.kind_id) }, {})
          .then(d => {
            if (!d) throw new Error('接口未返回详情数据');
            const item = (label, value, mono) =>
              '<div class="info-item"><div class="label">' + U.esc(label) + '</div><div class="value' + (mono ? ' mono' : '') + '">' + (value == null || value === '' ? '-' : U.esc(value)) + '</div></div>';
            c.setBody('<div class="info-grid">' +
              item('卡种名称', d.kind_name) +
              item('别名', d.kind_alias || '-') +
              item('分类', d.kind_category_name || (d.kind_category ? 'ID ' + d.kind_category : '未分类')) +
              item('卡种类型', L.kindType[d.kind_type] || ('类型 ' + d.kind_type)) +
              item('总库存', d.total_stock) +
              item('未售库存', d.stock) +
              item('已售数量', d.sold) +
              item('卡种成本', U.yuanText(d.cost)) +
              item('平均成本', U.yuanText(d.avg_cost)) +
              item('未售总成本', U.yuanText(d.total_cost)) +
              item('预警阈值', d.stock_warning) +
              item('卡号类型', L.cardType[d.card_type] || d.card_type) +
              item('密码类型', L.pwdType[d.pwd_type] || d.pwd_type) +
              item('分隔符', L.separator[d.separator] || d.separator) +
              item('卡号前缀', d.card_prefix || '-', true) +
              item('密码前缀', d.pwd_prefix || '-', true) +
              item('排序值', d.sort) +
              item('优先售出', d.priority_sale_name || (d.priority_sale === 1 ? '卡密库存' : '-')) +
              item('最后修改', d.modify_time || '-') +
              item('创建时间', d.create_time || '-') +
              item('卡种 ID', d.kind_id, true) +
              item('APP', d.app_name || d.app_id || '-') +
            '</div>');
          })
          .catch(e => { c.setBody(UI.errorBox(Api.message(e))); });
      }
    });
    return modal;
  }

  /* ================= 添加卡密库存 ================= */
  function openStockModal(kind) {
    const id = String(kind.kind_id);
    const rawCost = parseFloat(kind.cost);
    const costYuan = (isFinite(rawCost) && rawCost > 0) ? rawCost : 1;
    Modal.open({
      title: '添加卡密库存',
      subtitle: '卡种 ID ' + id,
      size: 'md',
      body:
        '<div class="stock-editor">' +
          '<div class="stock-target">' +
            '<span class="t-name">' + U.esc(kind.kind_name || '未命名卡种') + '</span>' +
            '<span class="t-stock"><span>未售</span><b>' + U.esc(kind.stock != null ? kind.stock : '-') + '</b></span>' +
          '</div>' +
          '<div class="se-block">' +
            '<div class="se-label"><label for="stCards">卡密内容<span class="req">*</span></label>' +
              '<span class="se-tools"><span class="line-count" id="stCount">0 条</span>' +
                '<button type="button" class="se-clear" data-act="clear-cards">清空</button></span>' +
            '</div>' +
            '<textarea class="textarea" id="stCards" rows="4" spellcheck="false" autocapitalize="off" autocomplete="off" ' +
              'placeholder="每行一条卡密，可直接粘贴&#10;ABC123456789&#10;DEF987654321"></textarea>' +
            '<div class="se-hint">每行一条，重复卡密会自动跳过；卡密写入「卡密密码」字段。</div>' +
          '</div>' +
          '<div class="se-block">' +
            '<div class="se-field"><label for="stCost">每张成本（元）</label>' +
              '<input class="input" id="stCost" type="number" step="0.01" min="0" inputmode="decimal" value="' + costYuan.toFixed(2) + '">' +
              '<span class="field-hint">= <b id="stCostFen">0</b> 分</span></div>' +
          '</div>' +
          '<div class="se-block se-options">' +
            '<label class="ios-switch-row" for="stPriority">' +
              '<span class="sw-text"><span class="sw-title">优先售出</span><span class="sw-sub">新卡密优先发货</span></span>' +
              '<input type="checkbox" id="stPriority" class="ios-switch" checked><span class="sw-track" aria-hidden="true"></span>' +
            '</label>' +
            '<label class="ios-switch-row" for="stCover">' +
              '<span class="sw-text"><span class="sw-title">覆盖现有库存</span><span class="sw-sub warn">将清空当前未售卡密</span></span>' +
              '<input type="checkbox" id="stCover" class="ios-switch"><span class="sw-track" aria-hidden="true"></span>' +
            '</label>' +
          '</div>' +
        '</div>',
      footer:
        '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="save">' + U.icon('check') + '提交添加</button>',
      onMount: function (c) {
        const ta = c.body.querySelector('#stCards');
        const counter = c.body.querySelector('#stCount');
        const costInput = c.body.querySelector('#stCost');
        const costFenEl = c.body.querySelector('#stCostFen');
        const saveBtn = c.foot.querySelector('[data-act="save"]');

        function lines() { return ta.value.split('\n').map(s => s.trim()).filter(Boolean); }
        function syncCount() {
          const n = lines().length;
          counter.textContent = n + ' 条';
          counter.classList.toggle('empty', n === 0);
        }
        function syncFen() {
          const v = parseFloat(costInput.value);
          const fen = isFinite(v) && v >= 0 ? Math.round(v * 100) : 0;
          costFenEl.textContent = String(fen);
        }
        ta.addEventListener('input', syncCount);
        costInput.addEventListener('input', syncFen);
        const clearBtn = c.body.querySelector('[data-act="clear-cards"]');
        if (clearBtn) clearBtn.addEventListener('click', function () { ta.value = ''; syncCount(); ta.focus(); });
        syncCount(); syncFen();

        c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));
        saveBtn.addEventListener('click', async function () {
          const list = lines();
          if (!list.length) { Toast.error('请输入至少一条卡密内容'); ta.focus(); return; }
          const cv = parseFloat(costInput.value);
          if (costInput.value.trim() === '' || !isFinite(cv) || cv < 0) { Toast.error('请填写正确的每张成本（元）'); costInput.focus(); return; }
          const fen = Math.round(cv * 100);
          if (list.length > 500) {
            const ok = await Confirm.ask({
              title: '批量提交确认',
              message: '本次将一次提交 ' + list.length + ' 条卡密，数据量较大时接口响应会变慢，确定继续？',
              confirmText: '继续提交'
            });
            if (!ok) return;
          }
          const payload = {
            kind_id: Number(id),
            cost: fen,
            is_cover: c.body.querySelector('#stCover').checked,
            is_repeat: true,
            is_priority: c.body.querySelector('#stPriority').checked,
            cards: list.map(l => ({ card_no: '', card_pwd: l }))
          };
          c.setBusy(true);
          this.innerHTML = '<span class="spinner"></span>提交中…';
          try {
            await Api.write('/api/open/kami/storage/create', payload);
            c.setBusy(false);
            c.close('done');
            Toast.success('已添加 ' + list.length + ' 条卡密');
            U.Cache.delPrefix('list:kami');
            await loadKinds({ page: state.page, force: true });
          } catch (e) {
            c.setBusy(false);
            this.innerHTML = U.icon('check') + '提交添加';
            Toast.error('添加失败：' + Api.message(e));
          }
        });
      }
    });
  }

  /* ================= 编辑卡种 ================= */
  function openKindEdit(kind) {
    const cardTypes = [[1, '文本'], [2, '二维码'], [3, '条形码'], [4, '图片链接'], [5, '相册链接']];
    const pwdTypes = [[1, '文本'], [2, '二维码'], [3, '条形码']];
    const seps = [[0, '无'], [1, '逗号'], [2, '空格'], [3, '|'], [4, '换行']];
    const opts = (arr, cur) => arr.map(p => '<option value="' + p[0] + '"' + (Number(cur) === p[0] ? ' selected' : '') + '>' + p[1] + '</option>').join('');
    const costYuan = (function () { const v = parseFloat(kind.cost); return isFinite(v) ? v : 0; })();
    const catVal = Number(kind.kind_category) > 0 ? String(kind.kind_category) : '';

    Modal.open({
      title: '编辑卡种',
      subtitle: 'ID ' + kind.kind_id,
      size: 'lg',
      body:
        '<div class="form-grid">' +
          '<div class="field"><label for="keName">卡种名称<span class="req">*</span></label><input class="input" id="keName" type="text" value="' + U.esc(kind.kind_name || '') + '"></div>' +
          '<div class="field"><label for="keAlias">卡种别名（可选）</label><input class="input" id="keAlias" type="text" value="' + U.esc(kind.kind_alias || '') + '"></div>' +
          '<div class="field"><label for="keCat">分类 ID</label><input class="input" id="keCat" type="number" inputmode="numeric" value="' + U.esc(catVal) + '" placeholder="留空表示不修改"></div>' +
          '<div class="field"><label for="keCost">卡种成本（元）</label><input class="input" id="keCost" type="number" step="0.01" min="0" inputmode="decimal" value="' + costYuan.toFixed(2) + '"></div>' +
          '<div class="field"><label for="keCardType">卡号类型<span class="req">*</span></label><select class="select" id="keCardType">' + opts(cardTypes, kind.card_type || 1) + '</select></div>' +
          '<div class="field"><label for="kePwdType">密码类型</label><select class="select" id="kePwdType">' + opts(pwdTypes, kind.pwd_type || 1) + '</select></div>' +
          '<div class="field"><label for="keCardPrefix">卡号前缀</label><input class="input" id="keCardPrefix" type="text" value="' + U.esc(kind.card_prefix || '') + '"></div>' +
          '<div class="field"><label for="kePwdPrefix">密码前缀</label><input class="input" id="kePwdPrefix" type="text" value="' + U.esc(kind.pwd_prefix || '') + '"></div>' +
          '<div class="field"><label for="keSep">分隔符</label><select class="select" id="keSep">' + opts(seps, kind.separator || 0) + '</select></div>' +
          '<div class="field"><label for="keWarning">预警阈值</label><input class="input" id="keWarning" type="number" min="0" inputmode="numeric" value="' + U.esc(Number(kind.stock_warning) > 0 ? kind.stock_warning : '') + '" placeholder="0 表示不预警"></div>' +
          '<div class="field"><label for="keSort">排序值</label><input class="input" id="keSort" type="number" inputmode="numeric" value="' + U.esc(kind.sort != null ? kind.sort : '') + '"></div>' +
        '</div>',
      footer:
        '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="save">' + U.icon('check') + '保存</button>',
      onMount: function (c) {
        const $ = sel => c.body.querySelector(sel);
        const init = { cost: $('#keCost').value, sep: $('#keSep').value, sort: $('#keSort').value, cardType: $('#keCardType').value };
        c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));
        const saveBtn = c.foot.querySelector('[data-act="save"]');
        saveBtn.addEventListener('click', async function () {
          const name = $('#keName').value.trim();
          if (!name) { Toast.error('请填写卡种名称'); $('#keName').focus(); return; }
          const payload = {
            kind_id: Number(kind.kind_id),
            kind_name: name,
            card_type: parseInt($('#keCardType').value, 10)
          };
          const alias = $('#keAlias').value.trim();
          if (alias) payload.kind_alias = alias;
          const cat = $('#keCat').value.trim();
          if (cat && parseInt(cat, 10) > 0) payload.kind_category = parseInt(cat, 10);
          const pwdType = parseInt($('#kePwdType').value, 10);
          if (pwdType) payload.pwd_type = pwdType;
          const cp = $('#keCardPrefix').value.trim();
          if (cp) payload.card_prefix = cp;
          const pp = $('#kePwdPrefix').value.trim();
          if (pp) payload.pwd_prefix = pp;
          const warning = $('#keWarning').value.trim();
          if (warning !== '' && parseInt(warning, 10) >= 0) payload.stock_warning = parseInt(warning, 10);
          const costStr = $('#keCost').value.trim();
          if (costStr !== init.cost) {
            const cv = parseFloat(costStr);
            if (costStr === '' || !isFinite(cv) || cv < 0) { Toast.error('卡种成本填写有误'); $('#keCost').focus(); return; }
            payload.cost = Math.round(cv * 100);
          }
          if ($('#keSep').value !== init.sep) payload.separator = parseInt($('#keSep').value, 10);
          const sortStr = $('#keSort').value.trim();
          if (sortStr !== '' && sortStr !== init.sort) {
            const sv = parseInt(sortStr, 10);
            if (isFinite(sv)) payload.sort = sv;
          }

          c.setBusy(true);
          this.innerHTML = '<span class="spinner"></span>保存中…';
          try {
            await Api.write('/api/open/kami/kind/edit', payload);
            c.setBusy(false);
            c.close('done');
            Toast.success('卡种已更新');
            U.Cache.delPrefix('list:kami');
            await loadKinds({ page: state.page, force: true });
          } catch (e) {
            c.setBusy(false);
            this.innerHTML = U.icon('check') + '保存';
            Toast.error('保存失败：' + Api.message(e));
          }
        });
      }
    });
  }

  /* ================= 新建卡种 ================= */
  function openKindCreate() {
    const kindTypes = [[1, '唯一卡'], [2, '图片']];
    const cardTypes = [[1, '文本'], [2, '二维码'], [3, '条形码'], [4, '图片链接'], [5, '相册链接']];
    const pwdTypes = [[1, '文本'], [2, '二维码'], [3, '条形码']];
    const seps = [[0, '无'], [1, '逗号'], [2, '空格'], [3, '|'], [4, '换行']];
    const opts = (arr, cur) => arr.map(p => '<option value="' + p[0] + '"' + (Number(cur) === p[0] ? ' selected' : '') + '>' + p[1] + '</option>').join('');

    Modal.open({
      title: '新建卡种',
      subtitle: '创建后可继续添加卡密库存',
      size: 'lg',
      body:
        '<div class="form-grid">' +
          '<div class="field"><label for="kcName">卡种名称<span class="req">*</span></label><input class="input" id="kcName" type="text" maxlength="60" placeholder="如：腾讯视频月卡" autocomplete="off"></div>' +
          '<div class="field"><label for="kcAlias">卡种别名（可选）</label><input class="input" id="kcAlias" type="text" maxlength="60" placeholder="便于内部识别" autocomplete="off"></div>' +
          '<div class="field"><label for="kcCat">所属分类</label><select class="select" id="kcCat" disabled><option value="">未分类</option></select></div>' +
          '<div class="field"><label for="kcKindType">卡种类型<span class="req">*</span></label><select class="select" id="kcKindType">' + opts(kindTypes, 1) + '</select>' +
            '<div class="field-hint">设置后不可更改</div></div>' +
          '<div class="field"><label for="kcCardType">卡号类型<span class="req">*</span></label><select class="select" id="kcCardType">' + opts(cardTypes, 1) + '</select></div>' +
          '<div class="field"><label for="kcPwdType">密码类型</label><select class="select" id="kcPwdType">' + opts(pwdTypes, 1) + '</select></div>' +
          '<div class="field"><label for="kcCardPrefix">卡号前缀（可选）</label><input class="input" id="kcCardPrefix" type="text" maxlength="50" placeholder="如：卡号："></div>' +
          '<div class="field"><label for="kcPwdPrefix">密码前缀（可选）</label><input class="input" id="kcPwdPrefix" type="text" maxlength="50" placeholder="如：密码："></div>' +
          '<div class="field"><label for="kcSep">分隔符</label><select class="select" id="kcSep">' + opts(seps, 0) + '</select></div>' +
          '<div class="field"><label for="kcCost">卡种成本（元）</label><input class="input" id="kcCost" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00"></div>' +
          '<div class="field"><label for="kcWarning">库存预警阈值</label><input class="input" id="kcWarning" type="number" min="0" inputmode="numeric" placeholder="0 表示不预警"></div>' +
          '<div class="field"><label for="kcSort">排序值</label><input class="input" id="kcSort" type="number" inputmode="numeric" placeholder="越大越靠前"></div>' +
        '</div>',
      footer:
        '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="save">' + U.icon('check') + '创建卡种</button>',
      onMount: function (c) {
        const $ = sel => c.body.querySelector(sel);
        const catSel = $('#kcCat');
        const fillCats = function (list) {
          const rows = ['<option value="">未分类</option>'];
          (list || []).forEach(function (cat) {
            rows.push('<option value="' + U.esc(cat.category_id) + '">' + U.esc(cat.category_name || ('分类 ' + cat.category_id)) + '</option>');
          });
          catSel.innerHTML = rows.join('');
          catSel.disabled = false;
        };
        if (state.cats && state.cats.length) fillCats(state.cats);
        else Api.read('/api/open/kami/category/list', {}, {})
          .then(data => fillCats((data && data.list) || []))
          .catch(() => fillCats([]));

        c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));
        const saveBtn = c.foot.querySelector('[data-act="save"]');
        saveBtn.addEventListener('click', async function () {
          const name = $('#kcName').value.trim();
          if (!name) { Toast.error('请填写卡种名称'); $('#kcName').focus(); return; }
          const payload = {
            kind_name: name,
            kind_type: parseInt($('#kcKindType').value, 10) || 1,
            card_type: parseInt($('#kcCardType').value, 10) || 1,
            pwd_type: parseInt($('#kcPwdType').value, 10) || 1,
            separator: parseInt($('#kcSep').value, 10) || 0
          };
          const alias = $('#kcAlias').value.trim();
          if (alias) payload.kind_alias = alias;
          if (catSel.value) payload.kind_category = parseInt(catSel.value, 10);
          const cp = $('#kcCardPrefix').value.trim();
          if (cp) payload.card_prefix = cp;
          const pp = $('#kcPwdPrefix').value.trim();
          if (pp) payload.pwd_prefix = pp;
          const costStr = $('#kcCost').value.trim();
          if (costStr !== '') {
            const cv = parseFloat(costStr);
            if (!isFinite(cv) || cv < 0) { Toast.error('卡种成本填写有误'); $('#kcCost').focus(); return; }
            payload.cost = Math.round(cv * 100);
          }
          const warnStr = $('#kcWarning').value.trim();
          if (warnStr !== '' && parseInt(warnStr, 10) >= 0) payload.stock_warning = parseInt(warnStr, 10);
          const sortStr = $('#kcSort').value.trim();
          if (sortStr !== '') {
            const sv = parseInt(sortStr, 10);
            if (isFinite(sv)) payload.sort = sv;
          }

          c.setBusy(true);
          this.innerHTML = '<span class="spinner"></span>创建中…';
          try {
            await Api.write('/api/open/kami/kind/create', payload);
            c.close('done');
            Toast.success('卡种已创建');
            U.Cache.delPrefix('list:kami');
            await loadKinds({ page: state.page, force: true });
          } catch (e) {
            c.setBusy(false);
            this.innerHTML = U.icon('check') + '创建卡种';
            Toast.error('创建失败：' + Api.message(e));
          }
        });
      }
    });
  }

  async function deleteKind(kind, btn) {
    const ok = await Confirm.ask({
      title: '删除卡种',
      message: '确定删除卡种「' + (kind.kind_name || kind.kind_id) + '」？\n该卡种下的所有卡密（含未售库存）也会一并删除，且不可恢复。',
      confirmText: '确认删除',
      danger: true
    });
    if (!ok) return;
    const restore = UI.btnLoading(btn, '删除中…');
    try {
      await Api.write('/api/open/kami/kind/delete', { kind_id: [Number(kind.kind_id)] });
      Toast.success('卡种已删除');
      U.Cache.delPrefix('list:kami');
      await loadKinds({ page: state.page, force: true });
    } catch (e) {
      Toast.error('删除失败：' + Api.message(e));
      restore();
    }
  }

  async function deleteCat(cat, btn) {
    const ok = await Confirm.ask({
      title: '删除卡密分类',
      message: '确定删除分类「' + (cat.category_name || cat.category_id) + '」？\n删除后该分类下的卡种将变为未分类。',
      confirmText: '确认删除',
      danger: true
    });
    if (!ok) return;
    const restore = UI.btnLoading(btn, '删除中…');
    try {
      await Api.write('/api/open/kami/category/delete', { category_id: [Number(cat.category_id)] });
      Toast.success('分类已删除');
      U.Cache.delPrefix('list:kami');
      await loadCats(true);
      if (state.items.length) loadKinds({ page: state.page, force: true });
    } catch (e) {
      Toast.error('删除失败：' + Api.message(e));
      restore();
    }
  }

  function findKind(id) { return state.items.find(k => String(k.kind_id) === String(id)); }
  function findCat(id) { return state.cats.find(c => String(c.category_id) === String(id)); }

  /* ================= 页签 ================= */
  function switchTab(tab) {
    state.tab = tab === 'category' ? 'category' : 'kind';
    const root = state.root;
    U.$$('.seg-btn', root).forEach(b => {
      const on = b.dataset.tab === state.tab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    root.querySelector('#kKindPane').hidden = state.tab !== 'kind';
    root.querySelector('#kCatPane').hidden = state.tab !== 'category';
    const searchBtn = root.querySelector('[data-act="kind-search"]');
    if (searchBtn) searchBtn.hidden = state.tab !== 'kind';
    const resetBtn = root.querySelector('[data-act="kind-reset"]');
    if (resetBtn) resetBtn.hidden = state.tab !== 'kind';
    const filterBtn = root.querySelector('[data-act="toggle-filter"]');
    if (filterBtn) filterBtn.hidden = state.tab !== 'kind';
    const newKindBtn = root.querySelector('[data-act="kind-new"]');
    if (newKindBtn) newKindBtn.hidden = state.tab !== 'kind';
    updateNote();
    if (state.tab === 'kind') {
      renderKinds();
      if (!state.items.length && !state.loading) loadKinds({ page: state.page });
    } else {
      renderCats();
      loadCats(false);
    }
  }

  function doKindSearch() {
    const root = state.root;
    state.name = root.querySelector('#kName').value;
    state.type = root.querySelector('#kType').value;
    state.category = root.querySelector('#kCat').value;
    loadKinds({ page: 1 });
  }

  function resetKindFilter() {
    const root = state.root;
    ['#kName', '#kType', '#kCat'].forEach(sel => { const el = root.querySelector(sel); if (el) el.value = ''; });
    state.name = ''; state.type = ''; state.category = '';
    loadKinds({ page: 1 });
  }

  function refresh() {
    const force = Config.get().forceOnRefresh !== false;
    if (state.tab === 'kind') return loadKinds({ page: state.page, force: force });
    return loadCats(force);
  }

  /* 供独立页顶栏「加库存」调用：先选卡种，再打开原有的库存弹窗 */
  function openAddStock() {
    const pick = (list) => {
      if (!list.length) { Toast.warn('暂无卡种，请先在闲管家里创建卡种'); return; }
      const options = list.map(k =>
        '<option value="' + U.esc(k.kind_id) + '">' + U.esc(k.kind_name || ('ID ' + k.kind_id)) +
        '（库存 ' + U.esc(k.stock != null ? k.stock : '-') + '）</option>'
      ).join('');
      const modal = Modal.open({
        title: '选择卡种',
        subtitle: '加库存',
        size: 'sm',
        body: '<div class="field"><label for="asKind">卡种</label><select class="select" id="asKind">' + options + '</select>' +
          '<div class="field-hint">共 ' + list.length + ' 个卡种' + (state.count > list.length ? '（当前已加载 ' + list.length + ' 个）' : '') + '</div></div>',
        footer: '<button type="button" class="btn btn-ghost" data-act="cancel">取消</button>' +
          '<button type="button" class="btn btn-primary" data-act="next">' + U.icon('check') + '下一步</button>',
        onMount: function (c) {
          c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.requestClose('cancel'));
          c.foot.querySelector('[data-act="next"]').addEventListener('click', function () {
            const id = c.body.querySelector('#asKind').value;
            const kind = list.find(k => String(k.kind_id) === String(id));
            if (!kind) { Toast.error('请选择卡种'); return; }
            c.close('next');
            openStockModal(kind);
          });
        }
      });
      return modal;
    };
    if (state.items.length) { pick(state.items.slice()); return; }
    Api.read('/api/open/kami/kind/list', { page_no: 1, page_size: 100 }, {})
      .then(data => pick((data && Array.isArray(data.list)) ? data.list : []))
      .catch(e => Toast.error('加载卡种失败：' + Api.message(e)));
  }

  function mount(root) {
    state.root = root;
    state.mounted = true;
    state.tab = 'kind';
    state.page = Number(state.page) || 1;
    state.pageSize = Number(Config.get().kamiPageSize) || 20;
    state.name = ''; state.type = ''; state.category = '';
    state.items = []; state.count = 0; state.ts = 0;
    state.loading = false; state.error = ''; state.syncError = '';
    state.cats = []; state.catsTs = 0; state.catsLoading = false; state.catsError = '';
    root.innerHTML = shellHtml();
    bindEvents(root);
    loadKinds({ page: state.page });
  }

  function bindEvents(root) {
    root.addEventListener('click', function (e) {
      const tabBtn = e.target.closest('.seg-btn[data-tab]');
      if (tabBtn && root.contains(tabBtn)) { switchTab(tabBtn.dataset.tab); return; }
      const actEl = e.target.closest('[data-act]');
      if (!actEl || !root.contains(actEl)) return;
      const act = actEl.dataset.act;
      const id = actEl.dataset.id;
      switch (act) {
        case 'toggle-filter': {
          const bar = root.querySelector('#kFilterBar');
          if (bar) { bar.hidden = !bar.hidden; actEl.classList.toggle('is-active', !bar.hidden); }
          break;
        }
        case 'refresh': e.preventDefault(); refresh(); break;
        case 'retry': if (state.tab === 'kind') loadKinds({ page: state.page, force: true }); else loadCats(true); break;
        case 'kind-search': doKindSearch(); break;
        case 'kind-reset': resetKindFilter(); break;
        case 'kind-new': openKindCreate(); break;
        case 'k-info': { const k = findKind(id); if (k) openKindInfo(k); break; }
        case 'k-stock': { const k = findKind(id); if (k) openStockModal(k); break; }
        case 'k-edit': { const k = findKind(id); if (k) openKindEdit(k); break; }
        case 'k-del': { const k = findKind(id); if (k) deleteKind(k, actEl); break; }
        case 'cat-new': openCatModal(null); break;
        case 'cat-edit': { const c = findCat(id); if (c) openCatModal(c); break; }
        case 'cat-del': { const c = findCat(id); if (c) deleteCat(c, actEl); break; }
      }
    });

    root.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.id && ['kName', 'kCat'].indexOf(e.target.id) !== -1) {
        e.preventDefault();
        doKindSearch();
      }
    });

    root.addEventListener('change', function (e) {
      if (e.target.id === 'kType') doKindSearch();
    });

    UI.Pager.bind(root, function (p) {
      if (state.tab !== 'kind') return;
      const totalPages = Math.max(1, Math.ceil((state.count || 0) / state.pageSize));
      if (p > totalPages) return;
      loadKinds({ page: p });
      const view = document.getElementById('view');
      if (view) view.scrollIntoView({ block: 'start' });
    });
  }

  function unmount() {
    state.mounted = false;
    state.reqSeq++;
    state.catsReqSeq++;
  }

  X.Pages = X.Pages || {};
  X.Pages.kami = {
    title: '卡密管理',
    subtitle: '卡种维护、批量添加卡密库存与分类管理',
    mount: mount,
    unmount: unmount,
    refresh: refresh,
    openAddStock: openAddStock
  };
})(window.XGJ = window.XGJ || {});
