import Foundation
import Network

/* =========================================================
   半离线本地服务（Hybrid Local Server）
   · 把打包进 App 的 WebAssets（index.html / stock.html / assets/ 目录）
     以 http://127.0.0.1:<port>/ 提供，WKWebView 加载本地页面，断网也能打开界面；
   · /api/ 下的请求反向代理到线上 https://ooxianyu.pages.dev
     （/api/gw 中转、/api/upload 图床上传、/api/img/... 图片读取等）；
   · 断网时代理返回 502 JSON，由网页层 toast 提示网络错误；
   · 端口固定从 17892 起尝试，保证 origin（含端口）稳定，localStorage 持久保留。
   ========================================================= */
final class LocalServer {
    static let shared = LocalServer()

    private static let preferredPorts: [UInt16] = [17892, 17893, 17894, 17895]
    private static let remoteBase = "https://ooxianyu.pages.dev"

    private let queue = DispatchQueue(label: "com.xianguanjia.localserver")
    private let session: URLSession
    private var listener: NWListener?
    private var started = false
    private var port: UInt16 = 0
    private var waiters: [(UInt16) -> Void] = []

    private init() {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.urlCache = nil
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 60
        cfg.httpMaximumConnectionsPerHost = 8
        session = URLSession(configuration: cfg)
    }

    /* Bundle 内的本地网页根目录（WebAssets folder reference） */
    private var webRoot: URL? {
        Bundle.main.resourceURL?.appendingPathComponent("WebAssets", isDirectory: true)
    }

    /* 启动本地 HTTP 服务；completion 在主线程回调，端口 0 表示启动失败（调用方回落线上地址） */
    func start(completion: @escaping (UInt16) -> Void) {
        queue.async { [weak self] in
            guard let self = self else { return }
            if self.port > 0 {
                let p = self.port
                DispatchQueue.main.async { completion(p) }
                return
            }
            self.waiters.append(completion)
            if self.started { return }
            guard let root = self.webRoot,
                  FileManager.default.fileExists(atPath: root.appendingPathComponent("index.html").path) else {
                let ws = self.waiters
                self.waiters = []
                DispatchQueue.main.async { ws.forEach { $0(0) } }
                return
            }
            self.started = true
            self.tryStart(0)
        }
    }

    private func tryStart(_ index: Int) {
        guard index < LocalServer.preferredPorts.count else {
            let ws = waiters
            waiters = []
            started = false
            DispatchQueue.main.async { ws.forEach { $0(0) } }
            return
        }
        let p = LocalServer.preferredPorts[index]
        do {
            let params = NWParameters.tcp
            params.allowLocalEndpointReuse = true
            let l = try NWListener(using: params, on: NWEndpoint.Port(rawValue: p)!)
            listener = l
            l.newConnectionHandler = { [weak self] conn in
                self?.handle(conn)
            }
            l.stateUpdateHandler = { [weak self, weak l] state in
                guard let self = self else { return }
                switch state {
                case .ready:
                    self.port = p
                    let ws = self.waiters
                    self.waiters = []
                    DispatchQueue.main.async { ws.forEach { $0(p) } }
                case .failed:
                    l?.cancel()
                    if self.port == 0 {
                        if self.listener === l { self.listener = nil }
                        self.tryStart(index + 1)
                    }
                default:
                    break
                }
            }
            l.start(queue: queue)
        } catch {
            tryStart(index + 1)
        }
    }

    /* ================= HTTP 请求解析 ================= */

    private struct Request {
        let method: String
        let target: String
        let headers: [String: String]
        let body: Data
    }

    private static let headerEnd = Data([13, 10, 13, 10])   // \r\n\r\n
    private static let crlf = Data([13, 10])

    private func handle(_ conn: NWConnection) {
        conn.start(queue: queue)
        receive(conn, buffer: Data())
    }

    private func receive(_ conn: NWConnection, buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 128 * 1024) { [weak self] data, _, isComplete, error in
            guard let self = self else { conn.cancel(); return }
            if error != nil { conn.cancel(); return }
            var buf = buffer
            if let data = data, !data.isEmpty { buf.append(data) }
            if let req = LocalServer.parseRequest(buf) {
                self.dispatch(req, conn)
                return
            }
            if isComplete || buf.count > 40 * 1024 * 1024 { conn.cancel(); return }
            self.receive(conn, buffer: buf)
        }
    }

    private static func parseRequest(_ data: Data) -> Request? {
        guard let range = data.range(of: headerEnd) else { return nil }
        let headData = data.subdata(in: 0..<range.lowerBound)
        guard let head = String(data: headData, encoding: .isoLatin1) else { return nil }
        let lines = head.components(separatedBy: "\r\n")
        guard let first = lines.first else { return nil }
        let parts = first.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
        guard parts.count >= 2 else { return nil }
        let method = String(parts[0]).uppercased()
        let target = String(parts[1])
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            if let i = line.firstIndex(of: ":") {
                let k = line[..<i].trimmingCharacters(in: .whitespaces).lowercased()
                let v = line[line.index(after: i)...].trimmingCharacters(in: .whitespaces)
                headers[k] = v
            }
        }
        let bodyStart = range.upperBound
        if (headers["transfer-encoding"] ?? "").lowercased().contains("chunked") {
            let raw = data.subdata(in: bodyStart..<data.count)
            guard let body = decodeChunked(raw) else { return nil }
            return Request(method: method, target: target, headers: headers, body: body)
        }
        var length = 0
        if let cl = headers["content-length"], let n = Int(cl), n > 0 { length = n }
        let available = data.count - bodyStart
        if available < length { return nil }
        var body = Data()
        if length > 0 { body = data.subdata(in: bodyStart..<(bodyStart + length)) }
        return Request(method: method, target: target, headers: headers, body: body)
    }

    /* Transfer-Encoding: chunked 解码（fetch Blob 上传可能走分块）；数据未收全返回 nil */
    private static func decodeChunked(_ raw: Data) -> Data? {
        var out = Data()
        var i = raw.startIndex
        while true {
            guard let lineRange = raw.range(of: crlf, options: [], in: i..<raw.endIndex) else { return nil }
            let lineData = raw.subdata(in: i..<lineRange.lowerBound)
            guard let line = String(data: lineData, encoding: .isoLatin1) else { return nil }
            let sizeStr = line.components(separatedBy: ";").first?.trimmingCharacters(in: .whitespaces) ?? ""
            guard let size = Int(sizeStr, radix: 16) else { return nil }
            i = lineRange.upperBound
            if size == 0 { return out }
            guard raw.endIndex - i >= size + 2 else { return nil }
            out.append(raw.subdata(in: i..<(i + size)))
            i += size + 2
        }
    }

    /* ================= 路由：静态资源 / API 代理 ================= */

    private func dispatch(_ req: Request, _ conn: NWConnection) {
        let target = req.target
        /* /api/* 与 /ping（中转服务连通性测试）都转发到线上；其余按本地静态资源处理 */
        if target.hasPrefix("/api/") || target == "/ping" || target.hasPrefix("/ping?") {
            proxy(req, conn)
        } else {
            serveStatic(req, conn)
        }
    }

    private static let mimeTypes: [String: String] = [
        "html": "text/html; charset=utf-8",
        "htm": "text/html; charset=utf-8",
        "css": "text/css; charset=utf-8",
        "js": "application/javascript; charset=utf-8",
        "mjs": "application/javascript; charset=utf-8",
        "json": "application/json; charset=utf-8",
        "svg": "image/svg+xml",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "webp": "image/webp",
        "ico": "image/x-icon",
        "txt": "text/plain; charset=utf-8",
        "woff2": "font/woff2"
    ]

    private func serveStatic(_ req: Request, _ conn: NWConnection) {
        guard req.method == "GET" || req.method == "HEAD" else {
            respond(conn, status: 405, reason: "Method Not Allowed", headers: ["Content-Type": "text/plain; charset=utf-8"], body: Data("Method Not Allowed".utf8))
            return
        }
        let rawPath = req.target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? "/"
        var rel = rawPath.removingPercentEncoding ?? rawPath
        if rel == "/" || rel.isEmpty { rel = "/index.html" }
        if rel.hasPrefix("/") { rel.removeFirst() }
        guard let root = webRoot?.standardizedFileURL else {
            respond(conn, status: 404, reason: "Not Found", headers: ["Content-Type": "text/plain; charset=utf-8"], body: Data("Not Found".utf8))
            return
        }
        let fileURL = root.appendingPathComponent(rel).standardizedFileURL
        guard fileURL.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: fileURL) else {
            respond(conn, status: 404, reason: "Not Found", headers: ["Content-Type": "text/plain; charset=utf-8"], body: Data("Not Found".utf8))
            return
        }
        let ext = fileURL.pathExtension.lowercased()
        let mime = LocalServer.mimeTypes[ext] ?? "application/octet-stream"
        let headers = [
            "Content-Type": mime,
            "Cache-Control": "no-store"
        ]
        respond(conn, status: 200, reason: "OK", headers: headers, body: data)
    }

    private func proxy(_ req: Request, _ conn: NWConnection) {
        guard let url = URL(string: LocalServer.remoteBase + req.target) else { badGateway(conn); return }
        var ureq = URLRequest(url: url)
        ureq.httpMethod = req.method
        ureq.cachePolicy = .reloadIgnoringLocalCacheData
        let forward: [(String, String)] = [
            ("content-type", "Content-Type"),
            ("x-access-token", "X-Access-Token"),
            ("x-force-refresh", "X-Force-Refresh"),
            ("accept", "Accept")
        ]
        for (lower, canonical) in forward {
            if let v = req.headers[lower], !v.isEmpty {
                ureq.setValue(v, forHTTPHeaderField: canonical)
            }
        }
        if req.method != "GET" && req.method != "HEAD" && !req.body.isEmpty {
            ureq.httpBody = req.body
        }
        session.dataTask(with: ureq) { [weak self] data, resp, err in
            guard let self = self else { return }
            guard err == nil, let data = data, let http = resp as? HTTPURLResponse else {
                self.badGateway(conn)
                return
            }
            var headers: [String: String] = [:]
            headers["Content-Type"] = http.value(forHTTPHeaderField: "Content-Type") ?? "application/json; charset=utf-8"
            headers["Cache-Control"] = http.value(forHTTPHeaderField: "Cache-Control") ?? "no-store"
            if let et = http.value(forHTTPHeaderField: "ETag") { headers["ETag"] = et }
            self.respond(conn, status: http.statusCode, reason: LocalServer.reasonPhrase(http.statusCode), headers: headers, body: data)
        }.resume()
    }

    private static func reasonPhrase(_ status: Int) -> String {
        switch status {
        case 200: return "OK"
        case 201: return "Created"
        case 204: return "No Content"
        case 301: return "Moved Permanently"
        case 302: return "Found"
        case 304: return "Not Modified"
        case 400: return "Bad Request"
        case 401: return "Unauthorized"
        case 403: return "Forbidden"
        case 404: return "Not Found"
        case 405: return "Method Not Allowed"
        case 413: return "Payload Too Large"
        case 415: return "Unsupported Media Type"
        case 500: return "Internal Server Error"
        case 502: return "Bad Gateway"
        case 503: return "Service Unavailable"
        default: return "Response"
        }
    }

    /* ================= 响应输出 ================= */

    private func respond(_ conn: NWConnection, status: Int, reason: String, headers: [String: String], body: Data) {
        var head = "HTTP/1.1 \(status) \(reason)\r\n"
        for (k, v) in headers { head += "\(k): \(v)\r\n" }
        head += "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        var out = Data(head.utf8)
        out.append(body)
        conn.send(content: out, completion: .contentProcessed { _ in conn.cancel() })
    }

    private func badGateway(_ conn: NWConnection) {
        let payload = "{\"code\":502,\"msg\":\"当前网络不可用，请检查网络后重试（已打开本地界面）\"}"
        let headers = [
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store"
        ]
        respond(conn, status: 502, reason: "Bad Gateway", headers: headers, body: Data(payload.utf8))
    }
}
