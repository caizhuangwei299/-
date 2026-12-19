/* UI 基础组件：Toast、Modal（对话框/抽屉）、Confirm、分页、状态字典 */
(function (X) {
  'use strict';
  const U = X.U;

  /* ============ 状态字典（来自闲管家开放接口枚举） ============ */
  const Labels = {
    productStatus: { 21: '待发布', 22: '已上架', 23: '已售出', 31: '已下架', 33: '售出下架', 36: '自动下架' },
    productTone: function (s) {
      if (s === 22) return 'green';
      if (s === 21) return 'amber';
      if (s === 23) return 'slate';
      if (s === 31) return 'red';
      if (s === 33 || s === 36) return 'red';
      return 'slate';
    },
    productText: function (s) { return Labels.productStatus[s] || ('状态异常(' + (s == null ? '空' : s) + ')'); },

    orderStatus: { 11: '待付款', 12: '待发货', 21: '已发货', 22: '已完成', 23: '已退款', 24: '已关闭' },
    orderTone: function (s) {
      return ({ 11: 'amber', 12: 'blue', 21: 'violet', 22: 'green', 23: 'red', 24: 'slate' })[s] || 'slate';
    },

    refundStatus: { 0: '未申请退款', 1: '待商家处理', 2: '待买家退货', 3: '待商家收货', 4: '退款关闭', 5: '退款成功', 6: '已拒绝退款', 8: '待确认退货地址' },
    refundTone: function (s) {
      return ({ 0: 'slate', 1: 'amber', 2: 'blue', 3: 'blue', 4: 'slate', 5: 'green', 6: 'red', 8: 'amber' })[s] || 'slate';
    },
    refundType: { 1: '仅退款', 2: '退货退款' },
    goodsStatus: { 1: '未收到货', 2: '已收到货', 3: '已寄回', 4: '未发货', 5: '卖家确认收货', 6: '已发货' },
    cardType: { 1: '文本', 2: '二维码', 3: '条形码', 4: '图片链接', 5: '相册链接' },
    pwdType: { 1: '文本', 2: '二维码', 3: '条形码' },
    kindType: { 1: '唯一卡', 2: '图片' },
    separator: { 0: '无', 1: '逗号', 2: '空格', 3: '|', 4: '换行' },
    orderType: { 7: '闲鱼订单' }
  };

  function badge(text, tone) {
    return '<span class="badge badge-' + (tone || 'slate') + '">' + U.esc(text) + '</span>';
  }

  /* ============ Toast ============ */
  const Toast = {
    root: null,
    max: 4,
    ensure: function () {
      if (!this.root) this.root = document.getElementById('toastRoot');
      return this.root;
    },
    show: function (msg, type, opts) {
      opts = opts || {};
      const root = this.ensure();
      if (!root) return;
      const iconName = ({ success: 'check', error: 'alert', warn: 'alert', info: 'info' })[type] || 'info';
      const el = document.createElement('div');
      el.className = 'toast toast-' + (type || 'info');
      el.setAttribute('role', type === 'error' ? 'alert' : 'status');
      el.innerHTML = '<span class="toast-ico">' + U.icon(iconName) + '</span><div class="toast-msg"></div><button class="toast-x" aria-label="关闭">' + U.icon('x') + '</button>';
      el.querySelector('.toast-msg').textContent = String(msg == null ? '' : msg);
      root.appendChild(el);
      if (X.Native && X.Native.isNative && (type === 'success' || type === 'error' || type === 'warn')) {
        X.Native.haptic(type === 'success' ? 'success' : (type === 'error' ? 'error' : 'warning'));
      }
      while (root.children.length > this.max) root.removeChild(root.firstChild);

      let closed = false;
      const dismiss = function () {
        if (closed) return;
        closed = true;
        el.classList.add('is-out');
        setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 180);
      };
      el.querySelector('.toast-x').addEventListener('click', dismiss);
      const timer = setTimeout(dismiss, opts.duration || (type === 'error' ? 5200 : 2800));
      el.addEventListener('mouseenter', () => clearTimeout(timer));
      return dismiss;
    },
    success: function (m, o) { return this.show(m, 'success', o); },
    error: function (m, o) { return this.show(m, 'error', o); },
    info: function (m, o) { return this.show(m, 'info', o); },
    warn: function (m, o) { return this.show(m, 'warn', o); }
  };

  /* ============ Modal ============ */
  const Modal = {
    stack: [],
    _keyHandler: null,
    open: function (opts) {
      opts = opts || {};
      const self = this;
      const variant = opts.variant || 'dialog';
      const size = opts.size || 'md';
      const dismissible = opts.dismissible !== false;

      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay' + (variant === 'drawer' ? ' is-drawer' : '') + (opts.className ? ' ' + opts.className : '');
      overlay.innerHTML =
        '<div class="modal-panel modal-' + size + '" role="dialog" aria-modal="true" tabindex="-1">' +
          '<header class="modal-head">' +
            '<div class="modal-head-text"><h3 class="modal-title"></h3><p class="modal-sub"></p></div>' +
            (dismissible ? '<button type="button" class="icon-btn modal-close" aria-label="关闭">' + U.icon('x') + '</button>' : '') +
          '</header>' +
          '<div class="modal-body"></div>' +
          '<footer class="modal-foot"></footer>' +
        '</div>';

      const panel = overlay.querySelector('.modal-panel');
      const bodyEl = overlay.querySelector('.modal-body');
      const footEl = overlay.querySelector('.modal-foot');
      const titleEl = overlay.querySelector('.modal-title');
      const subEl = overlay.querySelector('.modal-sub');
      const closeBtn = overlay.querySelector('.modal-close');
      const prevFocus = document.activeElement;
      let closed = false;

      const ctrl = {
        overlay: overlay,
        panel: panel,
        body: bodyEl,
        foot: footEl,
        opts: opts,
        setTitle: function (t, sub) {
          titleEl.textContent = t || '';
          subEl.textContent = sub || '';
          subEl.style.display = sub ? '' : 'none';
        },
        setBody: function (content) {
          bodyEl.innerHTML = '';
          if (typeof content === 'string') bodyEl.innerHTML = content;
          else if (content instanceof Node) bodyEl.appendChild(content);
        },
        setFooter: function (content) {
          footEl.innerHTML = '';
          if (typeof content === 'string') footEl.innerHTML = content;
          else if (content instanceof Node) footEl.appendChild(content);
          footEl.style.display = (footEl.innerHTML.trim() || footEl.childNodes.length) ? '' : 'none';
        },
        setBusy: function (busy) {
          panel.classList.toggle('is-busy', !!busy);
          U.$$('button, input, select, textarea', panel).forEach(el => {
            if (busy) { el.dataset.prevDisabled = el.disabled ? '1' : '0'; el.disabled = true; }
            else if (el.dataset.prevDisabled !== undefined) {
              el.disabled = el.dataset.prevDisabled === '1';
              delete el.dataset.prevDisabled;
            }
          });
        },
        close: function (reason) {
          if (closed) return;
          closed = true;
          overlay.classList.add('is-closing');
          const idx = self.stack.indexOf(ctrl);
          if (idx >= 0) self.stack.splice(idx, 1);
          if (!self.stack.length) {
            document.documentElement.classList.remove('no-scroll');
            if (X.Native) X.Native.overlay('modal', false);
          }
          setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 140);
          try { if (opts.onClose) opts.onClose(reason); } catch (e) { console.error(e); }
          if (prevFocus && typeof prevFocus.focus === 'function') {
            try { prevFocus.focus({ preventScroll: true }); } catch (e) {}
          }
        },
        /* 关闭前可被 onBeforeClose 拦截（返回 false 取消关闭） */
        requestClose: function (reason) {
          if (closed) return;
          if (typeof opts.onBeforeClose === 'function') {
            let r;
            try { r = opts.onBeforeClose(reason, ctrl); } catch (e) { console.error(e); }
            if (r === false) return;
          }
          ctrl.close(reason);
        }
      };

      ctrl.setTitle(opts.title || '', opts.subtitle || '');
      ctrl.setBody(opts.body || '');
      ctrl.setFooter(opts.footer || '');

      if (closeBtn) closeBtn.addEventListener('click', () => ctrl.requestClose('close'));
      overlay.addEventListener('mousedown', function (e) {
        if (e.target === overlay && dismissible) ctrl.requestClose('overlay');
      });

      document.body.appendChild(overlay);
      document.documentElement.classList.add('no-scroll');
      if (X.Native) X.Native.overlay('modal', true);
      self.stack.push(ctrl);
      self._bindKeys();

      requestAnimationFrame(() => {
        overlay.classList.add('is-open');
        // 自动聚焦：优先首个可输入控件
        const first = bodyEl.querySelector('input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled)') ||
          footEl.querySelector('button:not(:disabled)') || panel;
        try { first.focus({ preventScroll: true }); } catch (e) {}
      });

      if (typeof opts.onMount === 'function') {
        try { opts.onMount(ctrl); } catch (e) { console.error(e); }
      }
      return ctrl;
    },
    top: function () { return this.stack[this.stack.length - 1] || null; },
    closeTop: function (reason) {
      const top = this.top();
      if (top) top.close(reason);
    },
    _bindKeys: function () {
      if (this._keyHandler) return;
      this._keyHandler = function (e) {
        if (e.key === 'Escape') {
          if (document.querySelector('.lightbox')) return;   // 图片灯箱优先处理
          const top = Modal.top();
          if (top && top.opts.dismissible !== false) {
            e.preventDefault();
            top.requestClose('esc');
          }
        }
      };
      document.addEventListener('keydown', this._keyHandler);
    }
  };

  /* ============ Confirm ============ */
  const Confirm = {
    ask: function (o) {
      return new Promise(function (resolve) {
        let done = false;
        const finish = function (v) { if (!done) { done = true; resolve(v); } };
        const ctrl = Modal.open({
          title: o.title || '请确认',
          size: 'sm',
          body: '<div class="confirm-msg">' + U.esc(o.message || '') + '</div>',
          footer:
            '<button type="button" class="btn btn-ghost" data-act="cancel">' + U.esc(o.cancelText || '取消') + '</button>' +
            '<button type="button" class="btn ' + (o.danger ? 'btn-danger' : 'btn-primary') + '" data-act="ok">' + U.esc(o.confirmText || '确定') + '</button>',
          onClose: function () { finish(false); },
          onMount: function (c) {
            c.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => c.close('cancel'));
            const okBtn = c.foot.querySelector('[data-act="ok"]');
            okBtn.addEventListener('click', () => { finish(true); c.close('ok'); });
            setTimeout(() => { try { okBtn.focus(); } catch (e) {} }, 30);
          }
        });
        return ctrl;
      });
    }
  };

  /* ============ 分页 ============ */
  function pageWindow(page, totalPages) {
    if (totalPages <= 7) { const a = []; for (let i = 1; i <= totalPages; i++) a.push(i); return a; }
    const set = new Set([1, totalPages, page, page - 1, page + 1]);
    if (page <= 3) { set.add(2); set.add(3); set.add(4); }
    if (page >= totalPages - 2) { set.add(totalPages - 1); set.add(totalPages - 2); set.add(totalPages - 3); }
    const arr = Array.from(set).filter(n => n >= 1 && n <= totalPages).sort((a, b) => a - b);
    const out = [];
    let prev = 0;
    arr.forEach(n => {
      if (prev && n - prev > 1) out.push('gap');
      out.push(n);
      prev = n;
    });
    return out;
  }

  const Pager = {
    html: function (o) {
      const page = o.page || 1;
      const totalPages = o.totalPages || 0;
      const prevDisabled = page <= 1;
      const nextDisabled = totalPages ? page >= totalPages : !o.hasNext;
      let nums = '';
      if (totalPages > 1) {
        pageWindow(page, totalPages).forEach(p => {
          if (p === 'gap') nums += '<span class="pager-gap">…</span>';
          else nums += '<button type="button" class="pager-num' + (p === page ? ' is-active' : '') + '" data-pg="' + p + '">' + p + '</button>';
        });
      }
      let info = '';
      if (totalPages) info = '第 <b>' + page + '</b> / ' + totalPages + ' 页' + (o.total != null ? ' · 共 ' + o.total + ' ' + (o.unit || '条') : '');
      else info = '第 <b>' + page + '</b> 页';
      return '<div class="pager">' +
        '<div class="pager-info">' + info + '</div>' +
        '<div class="pager-ctrl">' +
          '<button type="button" class="btn btn-ghost btn-sm pager-prev" data-pg="' + (page - 1) + '"' + (prevDisabled ? ' disabled' : '') + '>' + U.icon('chevL') + '上一页</button>' +
          (nums ? '<div class="pager-nums">' + nums + '</div>' : '') +
          '<button type="button" class="btn btn-ghost btn-sm pager-next" data-pg="' + (page + 1) + '"' + (nextDisabled ? ' disabled' : '') + '>下一页' + U.icon('chevR') + '</button>' +
          (totalPages > 7 ? '<span class="pager-jump">跳至 <input type="number" inputmode="numeric" min="1" max="' + totalPages + '" class="input input-sm pager-input" aria-label="跳转页码"> 页</span>' : '') +
        '</div>' +
      '</div>';
    },
    /* 绑定容器内的分页事件；onChange(page) 返回 Promise 时自动禁用按钮 */
    bind: function (container, onChange) {
      if (!container) return;
      container.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-pg]');
        if (!btn || btn.disabled || !container.contains(btn)) return;
        const p = parseInt(btn.dataset.pg, 10);
        if (!p || p < 1) return;
        onChange(p);
      });
      container.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && e.target.classList.contains('pager-input')) {
          e.preventDefault();
          const v = parseInt(e.target.value, 10);
          if (v >= 1) onChange(v);
        }
      });
    }
  };

  /* ============ 骨架屏 / 空状态 ============ */
  const Skeleton = {
    rows: function (n, cls) {
      let s = '';
      for (let i = 0; i < n; i++) {
        s += '<div class="sk-row ' + (cls || '') + '">' +
          '<div class="sk sk-thumb"></div>' +
          '<div class="sk-lines"><div class="sk sk-line" style="width:' + (46 + (i * 13) % 30) + '%"></div><div class="sk sk-line sk-line-sm" style="width:' + (22 + (i * 7) % 16) + '%"></div></div>' +
          '<div class="sk sk-chip"></div><div class="sk sk-chip sk-chip-sm"></div>' +
        '</div>';
      }
      return '<div class="sk-list" aria-busy="true" aria-label="加载中">' + s + '</div>';
    }
  };

  const UI = {
    Labels: Labels,
    badge: badge,
    Toast: Toast,
    Modal: Modal,
    Confirm: Confirm,
    Pager: Pager,
    Skeleton: Skeleton,
    empty: function (iconName, title, desc, actionHtml) {
      return '<div class="empty">' +
        '<div class="empty-ico">' + U.icon(iconName || 'box') + '</div>' +
        '<div class="empty-title">' + U.esc(title || '暂无数据') + '</div>' +
        (desc ? '<div class="empty-desc">' + U.esc(desc) + '</div>' : '') +
        (actionHtml ? '<div class="empty-action">' + actionHtml + '</div>' : '') +
      '</div>';
    },
    errorBox: function (msg, retryAttr) {
      return '<div class="error-box">' +
        '<div class="error-ico">' + U.icon('alert') + '</div>' +
        '<div class="error-text"><b>加载失败</b><span>' + U.esc(msg || '未知错误') + '</span></div>' +
        (retryAttr ? '<button type="button" class="btn btn-soft btn-sm" ' + retryAttr + '>重试</button>' : '') +
      '</div>';
    },
    /* 按钮进入加载态 */
    btnLoading: function (btn, text) {
      if (!btn) return function () {};
      const oldHtml = btn.innerHTML;
      const oldDisabled = btn.disabled;
      btn.disabled = true;
      btn.classList.add('is-loading');
      if (text) btn.innerHTML = '<span class="spinner"></span>' + U.esc(text);
      return function restore() {
        btn.disabled = oldDisabled;
        btn.classList.remove('is-loading');
        btn.innerHTML = oldHtml;
      };
    }
  };

  X.Labels = Labels;
  X.UI = UI;
  X.Toast = Toast;
  X.Modal = Modal;
  X.Confirm = Confirm;
  X.Pager = Pager;
})(window.XGJ = window.XGJ || {});
