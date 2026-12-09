import SwiftUI
import WebKit

/// 裝著整個畫面的網頁視窗
struct StudioWebView: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        // studio://app/ 底下的檔案由 App 自己提供（不需要網路、不需要伺服器）
        cfg.setURLSchemeHandler(context.coordinator.files, forURLScheme: "studio")
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        let ucc = WKUserContentController()
        ucc.addScriptMessageHandler(context.coordinator.api, contentWorld: .page, name: "api")
        ucc.add(context.coordinator.native, name: "native")
        cfg.userContentController = ucc

        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.isOpaque = false
        wv.backgroundColor = UIColor(red: 0.07, green: 0.075, blue: 0.09, alpha: 1)
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.bounces = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.allowsLinkPreview = false
        if #available(iOS 16.4, *) { wv.isInspectable = true }
        context.coordinator.webView = wv
        MIDIManager.shared.webView = wv

        // 自動測試：直接跑示範歌曲
        let demo = ProcessInfo.processInfo.arguments.contains("-uitest-demo")
        let url = URL(string: "studio://app/index.html" + (demo ? "#demo" : ""))!
        wv.load(URLRequest(url: url))
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator {
        let files = LocalFiles()
        let api = ApiBridge()
        let native = NativeCommands()
        weak var webView: WKWebView?
    }
}

/// 提供 Web 資料夾裡的檔案（index.html、程式、樣式…）
final class LocalFiles: NSObject, WKURLSchemeHandler {
    private let root = Bundle.main.url(forResource: "Web", withExtension: nil)!

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        var path = url.path
        if path == "/" || path.isEmpty { path = "/index.html" }
        // 電腦版的檔案路徑是 /static/...，App 裡放在 Web/ 底下
        if path.hasPrefix("/static/") { path = String(path.dropFirst("/static".count)) }
        let file = root.appendingPathComponent(String(path.dropFirst()))
        guard file.standardizedFileURL.path.hasPrefix(root.standardizedFileURL.path),
              let data = try? Data(contentsOf: file) else {
            let r = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain"])!
            task.didReceive(r); task.didReceive(Data()); task.didFinish()
            return
        }
        let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                headerFields: ["Content-Type": Self.mime(file.pathExtension),
                                               "Cache-Control": "no-cache",
                                               "Access-Control-Allow-Origin": "*"])!
        task.didReceive(r)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    static func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "wav": return "audio/wav"
        case "mp3": return "audio/mpeg"
        case "onnx": return "application/octet-stream"
        default: return "application/octet-stream"
        }
    }
}

/// 網頁要 App 做的事：配對藍牙鋼琴、分享檔案、震動回饋
final class NativeCommands: NSObject, WKScriptMessageHandler {
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let d = message.body as? [String: Any], let cmd = d["cmd"] as? String else { return }
        switch cmd {
        case "bt": Presenter.showBluetoothPairing()
        case "haptic": UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case "share":
            let names = d["files"] as? [String] ?? []
            Presenter.share(names.map { Storage.shared.exports.appendingPathComponent($0) })
        default: break
        }
    }
}
