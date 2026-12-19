import SwiftUI
import WebKit
import UIKit

private let kHomeURL = "https://ooxianyu.pages.dev/"
private let kBgColor = Color(red: 0.909, green: 0.933, blue: 0.969)
private let kBrand = Color(red: 0.184, green: 0.435, blue: 0.929)
private let kBrandUI = UIColor(red: 0.184, green: 0.435, blue: 0.929, alpha: 1)
private let kTabBarHeight: CGFloat = 49

private struct RouteTab: Identifiable {
    let id: String
    let title: String
    let icon: String
    let iconActive: String
}

private let kTabs: [RouteTab] = [
    RouteTab(id: "products", title: "商品", icon: "shippingbox", iconActive: "shippingbox.fill"),
    RouteTab(id: "orders", title: "订单", icon: "doc.text", iconActive: "doc.text.fill"),
    RouteTab(id: "refunds", title: "售后", icon: "arrow.uturn.backward.circle", iconActive: "arrow.uturn.backward.circle.fill"),
    RouteTab(id: "kami", title: "卡密", icon: "ticket", iconActive: "ticket.fill"),
    RouteTab(id: "diag", title: "诊断", icon: "waveform.path.ecg", iconActive: "waveform.path.ecg")
]

@main
struct XianGuanJiaApp: App {
    init() {
        URLCache.shared = URLCache(memoryCapacity: 64 * 1024 * 1024,
                                   diskCapacity: 256 * 1024 * 1024,
                                   diskPath: nil)
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .preferredColorScheme(.light)
        }
    }
}

/* =========================================================
   根视图：全屏 WebView（延伸到底部安全区）+ 原生 TabBar +
   原生启动页 + 断网重试页
   ========================================================= */
struct ContentView: View {
    @StateObject private var model = WebViewModel()

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .bottom) {
                kBgColor.ignoresSafeArea()

                WebView(model: model)
                    .padding(.bottom, model.keyboardHeight)
                    .ignoresSafeArea(edges: .bottom)

                if model.loadFailed {
                    ErrorView(message: model.errorText) { model.reload() }
                        .ignoresSafeArea()
                }

                if !model.tabBarHidden {
                    NativeTabBar(active: model.activeTab, onSelect: { model.selectTab($0) })
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }

                if model.showLaunch {
                    LaunchView()
                        .ignoresSafeArea()
                        .transition(.opacity)
                }
            }
            .onAppear { model.updateSafeArea(bottom: geo.safeAreaInsets.bottom) }
            .onChange(of: geo.safeAreaInsets.bottom) { bottom in
                model.updateSafeArea(bottom: bottom)
            }
        }
        .ignoresSafeArea(.keyboard, edges: .bottom)
    }
}

/* =========================================================
   视图模型
   ========================================================= */
final class WebViewModel: ObservableObject {
    @Published var showLaunch = true
    @Published var activeTab = "products"
    @Published var tabBarHidden = false
    @Published var loadFailed = false
    @Published var errorText = ""
    /* 键盘高度：WebView 高度随键盘收缩，底部弹窗/输入框自然贴在键盘上方，不再顶起整页留白 */
    @Published var keyboardHeight: CGFloat = 0

    weak var webView: WKWebView?
    /* 当前首页地址：半离线时为本地服务 http://127.0.0.1:<port>/index.html，回落时为线上地址 */
    var homeURL: URL?

    private var safeBottom: CGFloat = 0
    private let launchStart = Date()
    private var launchHideScheduled = false
    private var kbObservers: [NSObjectProtocol] = []

    init() {
        let nc = NotificationCenter.default
        kbObservers.append(nc.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] note in
            let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect) ?? .zero
            let overlap = max(0, UIScreen.main.bounds.height - end.origin.y)
            let dur = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0.25
            withAnimation(.easeOut(duration: max(0.05, dur))) {
                self?.keyboardHeight = overlap
            }
            for delay in [0.05, 0.3] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    (self?.webView as? NoZoomWebView)?.fixOverflowOffset()
                }
            }
        })
        kbObservers.append(nc.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] note in
            let dur = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0.25
            withAnimation(.easeOut(duration: max(0.05, dur))) {
                self?.keyboardHeight = 0
            }
            for delay in [0.05, 0.3, 0.6] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    (self?.webView as? NoZoomWebView)?.fixOverflowOffset()
                }
            }
        })
    }

    deinit {
        kbObservers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    func updateSafeArea(bottom: CGFloat) {
        if abs(bottom - safeBottom) > 0.5 {
            safeBottom = bottom
            pushInsets()
        }
    }

    /* 把安全区与原生 TabBar 高度注入网页 CSS 变量 */
    func pushInsets() {
        guard let wv = webView, wv.url != nil else { return }
        let tabTotal = tabBarHidden ? 0 : Double(kTabBarHeight + safeBottom)
        let js = "window.XGJApp && window.XGJApp.setInsets(0, \(Double(safeBottom)), \(tabTotal));"
        wv.evaluateJavaScript(js, completionHandler: nil)
    }

    func setTabBarHidden(_ hidden: Bool) {
        if tabBarHidden == hidden { return }
        withAnimation(.easeInOut(duration: 0.22)) { tabBarHidden = hidden }
        pushInsets()
    }

    func setActiveTab(_ key: String) {
        if key.isEmpty || key == activeTab { return }
        activeTab = key
    }

    /* 原生 TabBar 点击 */
    func selectTab(_ key: String) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        activeTab = key
        if loadFailed { reload(); return }
        webView?.evaluateJavaScript("window.XGJApp && window.XGJApp.go('\(key)');", completionHandler: nil)
    }

    func hideLaunch() {
        guard showLaunch, !launchHideScheduled else { return }
        launchHideScheduled = true
        let delay = max(0, 0.6 - Date().timeIntervalSince(launchStart))
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self = self, self.showLaunch else { return }
            withAnimation(.easeOut(duration: 0.35)) { self.showLaunch = false }
        }
    }

    func reload() {
        loadFailed = false
        errorText = ""
        guard let wv = webView else { return }
        let url = wv.url ?? homeURL ?? URL(string: kHomeURL)
        if let url = url {
            wv.load(URLRequest(url: url))
        }
    }
}

/* 滚动代理：viewForZooming 返回 nil 从 UIScrollView 层禁掉捏合缩放；
   其余回调原样转发给 WebKit 原代理，保证滚动、吸顶等网页行为不变 */
private final class ZoomLockScrollDelegate: NSObject, UIScrollViewDelegate {
    weak var target: NSObject?

    override func responds(to aSelector: Selector!) -> Bool {
        if aSelector == #selector(UIScrollViewDelegate.viewForZooming(in:)) ||
           aSelector == #selector(UIScrollViewDelegate.scrollViewWillBeginZooming(_:with:)) {
            return true
        }
        return super.responds(to: aSelector) || (target?.responds(to: aSelector) ?? false)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        if let t = target, t.responds(to: aSelector) { return t }
        return super.forwardingTarget(for: aSelector)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { nil }

    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) {
        scrollView.pinchGestureRecognizer?.isEnabled = false
        (target as? UIScrollViewDelegate)?.scrollViewWillBeginZooming?(scrollView, with: view)
    }
}

/* =========================================================
   缩放锁 WKWebView：
   · 滚动代理层：viewForZooming -> nil，禁掉捏合缩放
   · 手势层：禁双击、禁捏合、多指触摸
   · 滚动层：min/maxZoomScale 锁 1、bouncesZoom 关闭
   · 运行时：KVO 监听 zoomScale，任何缩放立刻压回 1
   · 键盘层：聚焦输入框 / 键盘弹出时多次扫查复位
   ========================================================= */
final class NoZoomWebView: WKWebView {
    private let lockDelegate = ZoomLockScrollDelegate()
    private var zoomObserver: NSKeyValueObservation?
    private var keyboardObservers: [NSObjectProtocol] = []
    private var isResettingZoom = false

    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        installZoomLock()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        installZoomLock()
    }

    deinit {
        zoomObserver?.invalidate()
        keyboardObservers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    private func installZoomLock() {
        scrollView.bouncesZoom = false
        scrollView.minimumZoomScale = 1
        scrollView.maximumZoomScale = 1
        scrollView.pinchGestureRecognizer?.isEnabled = false
        scrollView.panGestureRecognizer.maximumNumberOfTouches = 1
        scrollView.isMultipleTouchEnabled = false
        hookScrollDelegate()

        zoomObserver = scrollView.observe(\.zoomScale, options: [.new]) { [weak self] sv, _ in
            guard let self = self, !self.isResettingZoom, sv.zoomScale > 1.001 else { return }
            if Thread.isMainThread {
                self.resetZoom(keepFocusVisible: true)
            } else {
                DispatchQueue.main.async { self.resetZoom(keepFocusVisible: true) }
            }
        }

        let nc = NotificationCenter.default
        let sweep: (Notification) -> Void = { [weak self] _ in self?.scheduleZoomSweep() }
        keyboardObservers.append(nc.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main, using: sweep))
        keyboardObservers.append(nc.addObserver(forName: UIResponder.keyboardDidShowNotification, object: nil, queue: .main, using: sweep))
        keyboardObservers.append(nc.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main, using: sweep))
    }

    /* 接管滚动代理（保留原代理做转发）；WebKit 若回写 delegate 会在这里重新接管 */
    private func hookScrollDelegate() {
        let current = scrollView.delegate
        if (current as? ZoomLockScrollDelegate) !== lockDelegate {
            lockDelegate.target = current as? NSObject
            scrollView.delegate = lockDelegate
        }
    }

    func detachScrollDelegate() {
        if (scrollView.delegate as? ZoomLockScrollDelegate) === lockDelegate {
            scrollView.delegate = lockDelegate.target as? UIScrollViewDelegate
        }
    }

    /* 键盘弹出 / 输入框聚焦后，网页会自动放大；多次扫查强制压回原始比例 */
    private func scheduleZoomSweep() {
        for delay in [0.02, 0.1, 0.25, 0.5, 0.9, 1.5, 2.5] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                self?.resetZoom(keepFocusVisible: true)
            }
        }
    }

    func resetZoom(keepFocusVisible: Bool = false) {
        guard !isResettingZoom else { return }
        let sv = scrollView
        if sv.minimumZoomScale != 1 { sv.minimumZoomScale = 1 }
        if sv.maximumZoomScale != 1 { sv.maximumZoomScale = 1 }
        fixOverflowOffset()
        guard sv.zoomScale > 1.001 else { return }
        isResettingZoom = true
        sv.bouncesZoom = false
        sv.setZoomScale(1, animated: false)
        isResettingZoom = false
        fixOverflowOffset()
        if keepFocusVisible {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { [weak self] in
                self?.fixOverflowOffset()
                self?.evaluateJavaScript("try{var a=document.activeElement;if(a&&a.scrollIntoView&&(a.tagName==='INPUT'||a.tagName==='TEXTAREA'||a.tagName==='SELECT'))a.scrollIntoView({block:'nearest',inline:'nearest'});}catch(e){}", completionHandler: nil)
            }
        }
    }

    /* 键盘/缩放过程中 WebKit 可能把滚动偏移顶出内容范围，露出底部大片空白：超出即拉回合法范围 */
    func fixOverflowOffset() {
        let sv = scrollView
        let minY = -sv.adjustedContentInset.top
        let maxY = max(minY, sv.contentSize.height - sv.bounds.height + sv.adjustedContentInset.bottom)
        let y = sv.contentOffset.y
        if y < minY - 0.5 || y > maxY + 0.5 {
            var p = sv.contentOffset
            p.y = min(max(y, minY), maxY)
            if !p.y.isNaN && !p.y.isInfinite {
                sv.setContentOffset(p, animated: false)
            }
        }
    }

    override func addGestureRecognizer(_ gestureRecognizer: UIGestureRecognizer) {
        if gestureRecognizer is UIPinchGestureRecognizer {
            gestureRecognizer.isEnabled = false
        } else if let tap = gestureRecognizer as? UITapGestureRecognizer, tap.numberOfTapsRequired >= 2 {
            gestureRecognizer.isEnabled = false
        }
        super.addGestureRecognizer(gestureRecognizer)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        hardenZoomGestures()
    }

    /* 递归关闭 WebKit 内部的缩放手势（双击 / 捏合），并持续锁住缩放范围 */
    func hardenZoomGestures() {
        hookScrollDelegate()
        if scrollView.bouncesZoom { scrollView.bouncesZoom = false }
        if scrollView.minimumZoomScale != 1 { scrollView.minimumZoomScale = 1 }
        if scrollView.maximumZoomScale != 1 { scrollView.maximumZoomScale = 1 }
        if scrollView.pinchGestureRecognizer?.isEnabled == true { scrollView.pinchGestureRecognizer?.isEnabled = false }
        if scrollView.panGestureRecognizer.maximumNumberOfTouches != 1 { scrollView.panGestureRecognizer.maximumNumberOfTouches = 1 }
        func walk(_ v: UIView) {
            if v.isMultipleTouchEnabled { v.isMultipleTouchEnabled = false }
            if v is UIScrollView, let sc = v as? UIScrollView {
                if sc.bouncesZoom { sc.bouncesZoom = false }
                if sc.maximumZoomScale != 1 { sc.maximumZoomScale = 1 }
                if sc.panGestureRecognizer.maximumNumberOfTouches != 1 { sc.panGestureRecognizer.maximumNumberOfTouches = 1 }
            }
            v.gestureRecognizers?.forEach { g in
                if g is UIPinchGestureRecognizer && g.isEnabled { g.isEnabled = false }
                if let tap = g as? UITapGestureRecognizer, tap.numberOfTapsRequired >= 2, g.isEnabled { g.isEnabled = false }
            }
            for sub in v.subviews { walk(sub) }
        }
        walk(self)
    }
}

/* =========================================================
   WKWebView 封装
   ========================================================= */
struct WebView: UIViewRepresentable {
    @ObservedObject var model: WebViewModel

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.ignoresViewportScaleLimits = false   // 让 App 内尊重页面的 user-scalable=no / maximum-scale=1

        let ucc = WKUserContentController()
        ucc.add(context.coordinator, name: "xgj")
        ucc.addUserScript(WebView.nativeShellScript())
        config.userContentController = ucc

        let wv = NoZoomWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = context.coordinator
        wv.uiDelegate = context.coordinator
        wv.allowsBackForwardNavigationGestures = false
        wv.allowsLinkPreview = false
        wv.scrollView.keyboardDismissMode = .interactive
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.scrollView.showsVerticalScrollIndicator = false
        wv.scrollView.delaysContentTouches = false
        wv.scrollView.bouncesZoom = false
        wv.scrollView.pinchGestureRecognizer?.isEnabled = false

        let bg = UIColor(red: 0.909, green: 0.933, blue: 0.969, alpha: 1)
        wv.isOpaque = false
        wv.backgroundColor = bg
        wv.scrollView.backgroundColor = bg

        let rc = UIRefreshControl()
        rc.tintColor = kBrandUI
        rc.addTarget(context.coordinator, action: #selector(Coordinator.handleRefresh(_:)), for: .valueChanged)
        wv.scrollView.refreshControl = rc

        context.coordinator.attach(wv)
        model.webView = wv

        /* 半离线：优先加载 App 内置的本地网页（http://127.0.0.1:端口/index.html，断网也能打开界面）；
           本地服务启动失败时回落线上地址 */
        LocalServer.shared.start { port in
            let local = port > 0 ? URL(string: "http://127.0.0.1:\(port)/index.html") : nil
            let target = local ?? URL(string: kHomeURL)
            model.homeURL = target
            if let target = target {
                wv.load(URLRequest(url: target))
            }
        }
        // 兜底：最多显示 6 秒启动页
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak model] in
            model?.hideLaunch()
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        (uiView as? NoZoomWebView)?.detachScrollDelegate()
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "xgj")
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
        uiView.stopLoading()
    }

    /* 首帧前注入：标记原生环境、隐藏网页自带底部导航、禁止缩放与聚焦放大（仅 App 内生效） */
    static func nativeShellScript() -> WKUserScript {
        return WKUserScript(source: nativeShellJS(), injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    /* 同一段脚本：首帧注入 + didCommit / didFinish 再直接执行一次兜底，确保必定生效 */
    static func nativeShellJS() -> String {
        let css = """
        html.is-native .tabbar{display:none!important}
        html.is-native{-webkit-text-size-adjust:100%!important;text-size-adjust:100%!important}
        html.is-native,html.is-native body{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}
        html.is-native,html.is-native *{touch-action:pan-x pan-y}
        html.is-native input,html.is-native textarea,html.is-native select{font-size:16px!important;-webkit-text-size-adjust:100%!important;-webkit-user-select:text;user-select:text;-webkit-touch-callout:default}
        html.is-native input[type=checkbox],html.is-native input[type=radio]{font-size:inherit!important}
        html.is-native code,html.is-native pre{-webkit-user-select:text;user-select:text}
        """
        var cssLiteral = "\"\""
        if let data = try? JSONSerialization.data(withJSONObject: [css]),
           let arr = String(data: data, encoding: .utf8),
           arr.count > 2 {
            cssLiteral = String(arr.dropFirst().dropLast())
        }
        let js = #"""
        (function(){
          var css = \#(cssLiteral);
          var locked = false;

          /* 把页面的 viewport meta 替换成唯一一条锁定版本（必须位于 <head> 内，否则 WebKit 不采纳） */
          function lockViewport(){
            try {
              var head = document.head;
              if (!head) return false;
              var metas = Array.prototype.slice.call(document.querySelectorAll('meta[name=viewport]'));
              var keep = null;
              for (var i = 0; i < metas.length; i++) {
                var m = metas[i];
                if (m.parentNode === head && m.getAttribute('data-xgj-vp') === '1') {
                  keep = m;
                } else if (m.parentNode) {
                  m.parentNode.removeChild(m);
                }
              }
              if (!keep) {
                keep = document.createElement('meta');
                keep.setAttribute('name', 'viewport');
                keep.setAttribute('data-xgj-vp', '1');
                head.insertBefore(keep, head.firstChild);
              }
              keep.setAttribute('content', 'width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover');
              locked = true;
              return true;
            } catch (e) { return false; }
          }

          function boot(){
            var de = document.documentElement;
            if (!de) return false;
            try { de.classList.add('is-native'); } catch (e) {}
            var head = document.head;
            if (head && !document.getElementById('xgj-native-nozoom')) {
              try {
                var s = document.createElement('style');
                s.id = 'xgj-native-nozoom';
                s.textContent = css;
                head.appendChild(s);
              } catch (e) {}
            }
            var ok = lockViewport();
            return !!(ok && head && document.getElementById('xgj-native-nozoom'));
          }

          window.__xgjNoZoom = boot;
          boot();

          /* head / 页面自带 viewport meta 是边解析边出现的：用 MutationObserver 持续纠正，直到 load 后稳定 */
          var mo = null;
          try {
            mo = new MutationObserver(function(){ boot(); });
            mo.observe(document.documentElement || document, { childList: true, subtree: true });
          } catch (e) {}
          function stopObserver(){
            try { if (mo) { mo.disconnect(); mo = null; } } catch (e) {}
          }
          function settle(){
            boot();
            setTimeout(function(){ boot(); stopObserver(); }, 1000);
          }
          if (document.readyState === 'complete') settle();
          else window.addEventListener('load', settle, { once: true });
          if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', boot, { once: true });
          }
          document.addEventListener('focusin', boot, { passive: true, capture: true });
          window.addEventListener('pageshow', boot);
          /* 再兜底：过一会儿强制刷新一次 viewport（部分 WebKit 版本首次 setAttribute 不立即生效） */
          [300, 900, 1800].forEach(function(ms){ setTimeout(boot, ms); });

          /* 手势兜底：禁双指缩放与双击放大 */
          ['gesturestart','gesturechange','gestureend'].forEach(function(n){
            document.addEventListener(n, function(e){ e.preventDefault(); }, { passive: false, capture: true });
          });
          document.addEventListener('touchstart', function(e){
            if (e.touches && e.touches.length > 1) e.preventDefault();
          }, { passive: false, capture: true });
          document.addEventListener('touchmove', function(e){
            if (e.touches && e.touches.length > 1) e.preventDefault();
          }, { passive: false, capture: true });
          var lastTouch = 0;
          document.addEventListener('touchend', function(e){
            if (e.touches && e.touches.length > 0) return;
            var now = Date.now();
            if (now - lastTouch <= 320) e.preventDefault();
            lastTouch = now;
          }, { passive: false, capture: true });
        })();
        """#
        return js
    }
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        private let model: WebViewModel
        private weak var webView: WKWebView?
        private var tokens: [NSKeyValueObservation] = []
        private var refreshFallback: DispatchWorkItem?

        init(model: WebViewModel) { self.model = model }

        func attach(_ wv: WKWebView) {
            webView = wv
            tokens.append(wv.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
                DispatchQueue.main.async {
                    if !view.isLoading {
                        self?.webView?.scrollView.refreshControl?.endRefreshing()
                    }
                }
            })
        }

        /* 原生下拉刷新：调用网页页面级刷新（不走整页重载） */
        @objc func handleRefresh(_ sender: UIRefreshControl) {
            guard let wv = webView else { sender.endRefreshing(); return }
            refreshFallback?.cancel()
            let fallback = DispatchWorkItem { [weak sender] in sender?.endRefreshing() }
            refreshFallback = fallback
            DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: fallback)

            let js = "return await (window.XGJApp && window.XGJApp.refresh ? window.XGJApp.refresh() : Promise.resolve(null));"
            wv.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { [weak self] result in
                DispatchQueue.main.async {
                    fallback.cancel()
                    sender.endRefreshing()
                    switch result {
                    case .success:
                        self?.haptic("success")
                    case .failure:
                        wv.reload()
                    }
                }
            }
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            webView.evaluateJavaScript(WebView.nativeShellJS(), completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.scrollView.refreshControl?.endRefreshing()
            if let nz = webView as? NoZoomWebView {
                nz.hardenZoomGestures()
                nz.resetZoom()
            }
            webView.evaluateJavaScript(WebView.nativeShellJS(), completionHandler: nil)
            for delay in [0.3, 1.0] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak webView] in
                    if let nz = webView as? NoZoomWebView {
                        nz.hardenZoomGestures()
                        nz.resetZoom()
                    }
                }
            }
            model.pushInsets()
            model.hideLaunch()
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
            model.errorText = ns.localizedDescription
            model.loadFailed = true
            model.hideLaunch()
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
            model.errorText = ns.localizedDescription
            model.loadFailed = true
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.reload()
        }

        /* target=_blank / 新窗口链接：留在当前 WebView 打开 */
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
                webView.load(URLRequest(url: url))
            }
            return nil
        }

        /* 网页 → 原生 消息 */
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                switch type {
                case "route":
                    let key = (body["key"] as? String) ?? ""
                    self.model.setActiveTab(key == "stock" ? "kami" : key)
                case "overlay":
                    self.model.setTabBarHidden((body["open"] as? Bool) ?? false)
                case "haptic":
                    self.haptic((body["style"] as? String) ?? "light")
                case "ready":
                    self.model.hideLaunch()
                default:
                    break
                }
            }
        }

        func haptic(_ style: String) {
            switch style {
            case "success":
                let g = UINotificationFeedbackGenerator(); g.prepare(); g.notificationOccurred(.success)
            case "error":
                let g = UINotificationFeedbackGenerator(); g.prepare(); g.notificationOccurred(.error)
            case "warning":
                let g = UINotificationFeedbackGenerator(); g.prepare(); g.notificationOccurred(.warning)
            case "medium":
                let g = UIImpactFeedbackGenerator(style: .medium); g.prepare(); g.impactOccurred()
            case "heavy":
                let g = UIImpactFeedbackGenerator(style: .heavy); g.prepare(); g.impactOccurred()
            default:
                let g = UIImpactFeedbackGenerator(style: .light); g.prepare(); g.impactOccurred()
            }
        }
    }
}

/* =========================================================
   原生底部 TabBar：毛玻璃 + SF Symbols + 安全区延伸
   ========================================================= */
struct NativeTabBar: View {
    let active: String
    let onSelect: (String) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(kTabs) { tab in
                TabBarItem(tab: tab, isOn: active == tab.id) {
                    onSelect(tab.id)
                }
            }
        }
        .background(.ultraThinMaterial, ignoresSafeAreaEdges: .bottom)
        .overlay(
            Rectangle()
                .fill(Color.black.opacity(0.07))
                .frame(height: 0.5),
            alignment: .top
        )
    }
}

private struct TabBarItem: View {
    let tab: RouteTab
    let isOn: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 2) {
                Image(systemName: isOn ? tab.iconActive : tab.icon)
                    .font(.system(size: 20, weight: .semibold))
                    .frame(height: 24)
                Text(tab.title)
                    .font(.system(size: 10.5, weight: isOn ? .bold : .medium))
            }
            .foregroundColor(isOn ? kBrand : Color(red: 0.45, green: 0.50, blue: 0.58))
            .frame(maxWidth: .infinity)
            .padding(.top, 7)
            .padding(.bottom, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(TabPressStyle())
    }
}

private struct TabPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.55 : 1)
            .scaleEffect(configuration.isPressed ? 0.94 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/* =========================================================
   品牌启动页
   ========================================================= */
struct LaunchView: View {
    @State private var breathing = false

    private var appVersion: String {
        let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        return "v\(short) (\(build))"
    }

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [Color(red: 0.16, green: 0.38, blue: 0.93), Color(red: 0.38, green: 0.57, blue: 1.0)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .ignoresSafeArea()

            VStack(spacing: 14) {
                ZStack {
                    RoundedRectangle(cornerRadius: 27, style: .continuous)
                        .fill(LinearGradient(
                            colors: [Color(red: 0.30, green: 0.53, blue: 1.0), Color(red: 0.13, green: 0.30, blue: 0.88)],
                            startPoint: .topLeading, endPoint: .bottomTrailing))
                        .frame(width: 96, height: 96)
                        .overlay(
                            RoundedRectangle(cornerRadius: 27, style: .continuous)
                                .stroke(Color.white.opacity(0.32), lineWidth: 1)
                        )
                        .shadow(color: Color.black.opacity(0.22), radius: 20, x: 0, y: 12)
                    Text("管")
                        .font(.system(size: 50, weight: .heavy))
                        .foregroundColor(.white)
                }
                .scaleEffect(breathing ? 1.04 : 0.97)

                Text("闲管家")
                    .font(.system(size: 23, weight: .bold))
                    .foregroundColor(.white)
                Text("闲鱼卖家工作台")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundColor(.white.opacity(0.74))
                Text(appVersion)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.white.opacity(0.52))
                    .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear {
            withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) {
                breathing = true
            }
        }
    }
}

/* =========================================================
   断网 / 加载失败重试页
   ========================================================= */
struct ErrorView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            ZStack {
                Circle()
                    .fill(Color.white.opacity(0.75))
                    .frame(width: 86, height: 86)
                Image(systemName: "wifi.exclamationmark")
                    .font(.system(size: 32, weight: .semibold))
                    .foregroundColor(kBrand)
            }
            Text("无法连接闲管家")
                .font(.system(size: 19, weight: .bold))
                .foregroundColor(Color(red: 0.08, green: 0.12, blue: 0.20))
            Text(message.isEmpty ? "请检查网络后重试" : message)
                .font(.system(size: 13))
                .foregroundColor(Color(red: 0.37, green: 0.43, blue: 0.52))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 36)
            Button(action: retry) {
                Text("重新加载")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 34)
                    .padding(.vertical, 12)
                    .background(Capsule().fill(kBrand))
            }
            .padding(.top, 6)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(kBgColor)
    }
}
