import SwiftUI
import WebKit

private let kHomeURL = "https://ooxianyu.pages.dev/"
private let kBgColor = Color(red: 0.909, green: 0.933, blue: 0.969)

@main
struct XianGuanJiaApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
                .preferredColorScheme(.light)
        }
    }
}

struct ContentView: View {
    @StateObject private var model = WebViewModel()

    var body: some View {
        ZStack {
            kBgColor.ignoresSafeArea()
            WebView(model: model)
            if model.showSplash {
                VStack(spacing: 14) {
                    ProgressView()
                    Text("正在打开闲管家…")
                        .font(.system(size: 13))
                        .foregroundColor(Color(red: 0.37, green: 0.43, blue: 0.52))
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(kBgColor)
                .transition(.opacity)
            }
        }
    }
}

final class WebViewModel: ObservableObject {
    @Published var showSplash = true
    weak var webView: WKWebView?

    func hideSplash() {
        guard showSplash else { return }
        withAnimation(.easeOut(duration: 0.25)) { showSplash = false }
    }
}

struct WebView: UIViewRepresentable {
    @ObservedObject var model: WebViewModel

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = context.coordinator
        wv.uiDelegate = context.coordinator
        wv.allowsBackForwardNavigationGestures = true
        wv.scrollView.keyboardDismissMode = .interactive
        wv.scrollView.contentInsetAdjustmentBehavior = .never

        let bg = UIColor(red: 0.909, green: 0.933, blue: 0.969, alpha: 1)
        wv.isOpaque = false
        wv.backgroundColor = bg
        wv.scrollView.backgroundColor = bg

        let rc = UIRefreshControl()
        rc.tintColor = UIColor(red: 0.184, green: 0.435, blue: 0.929, alpha: 1)
        rc.addTarget(context.coordinator, action: #selector(Coordinator.handleRefresh(_:)), for: .valueChanged)
        wv.scrollView.refreshControl = rc

        context.coordinator.attach(wv)
        model.webView = wv

        if let url = URL(string: kHomeURL) {
            wv.load(URLRequest(url: url))
        }
        // 兜底：最多显示 6 秒启动层
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak model] in
            model?.hideSplash()
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let model: WebViewModel
        private weak var webView: WKWebView?
        private var tokens: [NSKeyValueObservation] = []

        init(model: WebViewModel) { self.model = model }

        func attach(_ wv: WKWebView) {
            webView = wv
            tokens.append(wv.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
                guard let self = self else { return }
                DispatchQueue.main.async {
                    if !view.isLoading {
                        view.scrollView.refreshControl?.endRefreshing()
                        self.model.hideSplash()
                    }
                }
            })
        }

        @objc func handleRefresh(_ sender: UIRefreshControl) {
            webView?.reload()
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
                self?.webView?.scrollView.refreshControl?.endRefreshing()
            }
        }

        /* target=_blank / 新窗口链接：留在当前 WebView 打开 */
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
                webView.load(URLRequest(url: url))
            }
            return nil
        }
    }
}
