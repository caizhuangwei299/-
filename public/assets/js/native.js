/* 原生 App 桥接：iOS 壳 ↔ 网页（触感反馈、原生 TabBar、覆盖层避让、启动页就绪、原生拉刷新） */
(function (X) {
  'use strict';
  const handler = (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.xgj) || null;
  const isNative = !!handler;
  const overlays = {};

  function post(msg) {
    if (!handler) return;
    try { handler.postMessage(msg); } catch (e) {}
  }

  function isIndexApp() {
    return !!(document.getElementById('view') && document.querySelector('aside.sidebar'));
  }

  const Native = {
    isNative: isNative,
    post: post,
    /* 告诉原生壳当前 Tab / 独立页 */
    route: function (key) { post({ type: 'route', key: String(key || '') }); },
    /* 首屏壳就绪，隐藏原生启动页 */
    ready: function () { post({ type: 'ready' }); },
    /* 弹窗 / 命令面板打开时隐藏原生 TabBar，关闭时恢复 */
    overlay: function (name, on) {
      if (!isNative) return;
      if (on) overlays[name] = true; else delete overlays[name];
      post({ type: 'overlay', open: Object.keys(overlays).length > 0 });
    },
    haptic: function (style) {
      if (!isNative) return;
      post({ type: 'haptic', style: style || 'light' });
    }
  };

  /* 供 Swift 调用的全局接口 */
  window.XGJApp = {
    /* 原生 TabBar 点击：切换页面；点当前 Tab 回顶部；在独立页(加库存)则回到主 SPA */
    go: function (key) {
      key = String(key || 'products');
      if (isIndexApp()) {
        const cur = String(location.hash || '').replace(/^#\/?/, '').split('?')[0].replace(/\/+$/, '') || 'products';
        if (cur === key) {
          try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
        } else {
          location.hash = '#/' + key;
        }
      } else {
        location.href = 'index.html#/' + key;
      }
    },
    /* 壳注入安全区与原生 TabBar 高度（像素） */
    setInsets: function (top, safeBottom, bottom) {
      const st = document.documentElement.style;
      st.setProperty('--app-top', Math.max(0, Number(top) || 0) + 'px');
      st.setProperty('--app-safe-bottom', Math.max(0, Number(safeBottom) || 0) + 'px');
      st.setProperty('--app-bottom', Math.max(0, Number(bottom) || 0) + 'px');
    },
    /* 原生下拉刷新默认实现（主 SPA 会被 app.js 覆盖为真正的数据刷新） */
    refresh: function () {
      const btn = document.getElementById('globalRefresh');
      if (btn) { try { btn.click(); } catch (e) {} }
      return new Promise(function (resolve) { setTimeout(resolve, 650); });
    }
  };

  if (isNative) {
    document.documentElement.classList.add('is-native');

    /* 全局触感反馈：点击可交互控件时轻触（label 交由内部控件触发，避免双震） */
    const SEL = '.btn, .icon-btn, .tab-item, .chip, .seg-btn, .pager-num, .store-chip, .pill-latency, .cmd-btn, .palette-item, .side-cmd, .ios-switch, .back-top';
    document.addEventListener('click', function (e) {
      const t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('label')) return;
      const el = t.closest(SEL);
      if (!el || el.disabled) return;
      Native.haptic('light');
    }, true);

    const fireReady = function () { setTimeout(function () { Native.ready(); }, 50); };
    if (document.readyState === 'complete') fireReady();
    else window.addEventListener('load', fireReady);
  }

  X.Native = Native;
})(window.XGJ = window.XGJ || {});
