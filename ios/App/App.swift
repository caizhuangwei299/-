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

    weak var webView: WKWebView?

    private var safeBottom: CGFloat = 0
    private let launchStart = Date()
    private var launchHideScheduled = false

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
        let url = wv.url ?? URL(string: kHomeURL)
        if let url = url {
            wv.load(URLRequest(url: url))
        }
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

        let ucc = WKUserContentController()
        ucc.add(context.coordinator, name: "xgj")
        ucc.addUserScript(WebView.nativeShellScript())
        config.userContentController = ucc

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = context.coordinator
        wv.uiDelegate = context.coordinator
        wv.allowsBackForwardNavigationGestures = false
        wv.allowsLinkPreview = false
        wv.scrollView.keyboardDismissMode = .interactive
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.scrollView.showsVerticalScrollIndicator = false
        wv.scrollView.delaysContentTouches = false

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

        if let url = URL(string: kHomeURL) {
            wv.load(URLRequest(url: url))
        }
        // 兜底：最多显示 6 秒启动页
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak model] in
            model?.hideLaunch()
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "xgj")
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
        uiView.stopLoading()
    }

    /* 首帧前注入：标记原生环境、隐藏网页自带底部导航（避免闪一下） */
    static func nativeShellScript() -> WKUserScript {
        let css = "html.is-native .tabbar{display:none!important}"
        var cssLiteral = "\"\""
        if let data = try? JSONSerialization.data(withJSONObject: [css]),
           let arr = String(data: data, encoding: .utf8),
           arr.count > 2 {
            cssLiteral = String(arr.dropFirst().dropLast())
        }
        let js = "(function(){document.documentElement.classList.add('is-native');" +
            "var s=document.createElement('style');s.textContent=\(cssLiteral);" +
            "(document.head||document.documentElement).appendChild(s);})();"
        return WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)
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

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.scrollView.refreshControl?.endRefreshing()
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
