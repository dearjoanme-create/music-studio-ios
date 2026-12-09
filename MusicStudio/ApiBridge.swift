import Foundation
import WebKit
import AVFoundation

/// 電腦版畫面呼叫的 /api/...，在 App 裡由這裡回答（取代電腦版的 Python 後台）
final class ApiBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let st = Storage.shared

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let req = message.body as? [String: Any] else { replyHandler(Self.err(400, "bad request"), nil); return }
        Task.detached(priority: .userInitiated) {
            let res = await self.route(req)
            await MainActor.run { replyHandler(res, nil) }
        }
    }

    // ---------------------------------------------------------------- 回覆格式
    static func json(_ obj: Any, _ status: Int = 200) -> [String: Any] {
        let d = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
        return ["status": status, "type": "application/json", "body": String(data: d, encoding: .utf8) ?? "{}"]
    }
    static func raw(_ data: Data, _ type: String) -> [String: Any] {
        ["status": 200, "type": type, "b64": true, "body": data.base64EncodedString()]
    }
    static func text(_ s: String, _ type: String) -> [String: Any] { ["status": 200, "type": type, "body": s] }
    static func err(_ status: Int, _ detail: String) -> [String: Any] { json(["detail": detail], status) }
    static let later = "iPad／iPhone 版的這個功能下一版加入"

    private func bodyJSON(_ req: [String: Any]) -> [String: Any] {
        guard let s = req["body"] as? String, let d = s.data(using: .utf8),
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [:] }
        return j
    }

    // ---------------------------------------------------------------- 路由
    private func route(_ req: [String: Any]) async -> [String: Any] {
        let method = (req["method"] as? String ?? "GET").uppercased()
        let path = req["path"] as? String ?? ""
        let p = path.split(separator: "/").map(String.init)   // ["api", "projects", pid, ...]
        guard p.first == "api", p.count >= 2 else { return Self.err(404, "not found") }

        switch (method, p[1]) {
        case ("GET", "settings"): return Self.json(st.settings())
        case ("PUT", "settings"): return Self.json(st.saveSettings(bodyJSON(req)))
        case ("GET", "engine"): return Self.json(["neural": false, "platform": "ios"])
        case ("GET", "samples") where p.count == 3:
            let name = p[2]
            if let d = await st.sample(name) { return Self.raw(d, "text/javascript") }
            return Self.err(502, "音色下載失敗，請確認有連上網路")
        case ("GET", "midi") where p.count == 3 && p[2] == "inputs":
            let names = MIDIManager.shared.inputNames
            return Self.json(["ok": true, "inputs": names, "current": names.first ?? ""])
        case ("POST", "midi"):
            MIDIManager.shared.connectAll()
            let names = MIDIManager.shared.inputNames
            let want = bodyJSON(req)["name"] as? String ?? ""
            return Self.json(["ok": true, "current": names.contains(want) ? want : (names.first ?? "")])
        case (_, "ai"):
            return Self.err(501, Self.later)
        case (_, "projects"):
            return await projects(method, p, req)
        default:
            return Self.err(404, "not found")
        }
    }

    private func projects(_ method: String, _ p: [String], _ req: [String: Any]) async -> [String: Any] {
        if p.count == 2 {
            if method == "GET" { return Self.json(st.listProjects()) }
            if method == "POST" {
                let name = (bodyJSON(req)["name"] as? String ?? "").trimmingCharacters(in: .whitespaces)
                return Self.json(["id": st.createProject(name: name.isEmpty ? "未命名歌曲" : name)])
            }
        }
        guard p.count >= 3, Storage.safeId(p[2]) else { return Self.err(400, "bad id") }
        let pid = p[2]
        if p.count == 3 {
            switch method {
            case "GET":
                guard let d = st.readProject(pid) else { return Self.err(404, "找不到這首歌") }
                return Self.text(String(data: d, encoding: .utf8) ?? "{}", "application/json")
            case "PUT":
                let body = (req["body"] as? String ?? "").data(using: .utf8) ?? Data()
                return st.writeProject(pid, body) ? Self.json(["ok": true]) : Self.err(500, "存檔失敗")
            case "DELETE":
                st.deleteProject(pid); return Self.json(["ok": true])
            default: break
            }
        }
        let action = p.count >= 4 ? p[3] : ""
        switch action {
        case "audio" where p.count == 5:
            guard let f = st.audioFile(pid, p[4]), let d = try? Data(contentsOf: f) else { return Self.err(404, "找不到錄音檔") }
            return Self.raw(d, "audio/wav")
        case "export_audio":
            return await exportAudio(req)
        case "save_export":
            return saveExport(bodyJSON(req))
        case "export_musicxml", "import", "transcribe", "detect_tempo":
            return Self.err(501, Self.later)
        default:
            return Self.err(404, "not found")
        }
    }

    // ---------------------------------------------------------------- 匯出
    /// 畫面已經把歌曲算成 WAV 傳過來；要「適合分享」的版本就轉成 M4A（AAC），體積小、LINE 和 iPhone 都能直接播
    private func exportAudio(_ req: [String: Any]) async -> [String: Any] {
        let fmt = (req["fields"] as? [String: String])?["fmt"] ?? "wav"
        let files = req["files"] as? [[String: Any]] ?? []
        var saved: [URL] = []
        for f in files {
            guard let b64 = f["b64"] as? String, let data = Data(base64Encoded: b64) else { continue }
            let base = Storage.safeName(((f["filename"] as? String) ?? "歌曲").replacingOccurrences(of: ".wav", with: ""))
            let wav = st.exports.appendingPathComponent(base + ".wav")
            try? data.write(to: wav, options: .atomic)
            if fmt == "mp3" {
                let m4a = st.exports.appendingPathComponent(base + ".m4a")
                if (try? Self.wavToM4A(wav, m4a)) != nil {
                    try? FileManager.default.removeItem(at: wav)
                    saved.append(m4a); continue
                }
            }
            saved.append(wav)
        }
        Presenter.share(saved)
        return Self.json(["folder": "匯出", "files": saved.map { $0.lastPathComponent }])
    }

    static func wavToM4A(_ src: URL, _ dst: URL) throws {
        let input = try AVAudioFile(forReading: src)
        let fmt = input.processingFormat
        try? FileManager.default.removeItem(at: dst)
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: fmt.sampleRate,
            AVNumberOfChannelsKey: fmt.channelCount,
            AVEncoderBitRateKey: 256_000,
        ]
        let out = try AVAudioFile(forWriting: dst, settings: settings, commonFormat: fmt.commonFormat, interleaved: fmt.isInterleaved)
        let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: 32768)!
        while input.framePosition < input.length {
            try input.read(into: buf)
            if buf.frameLength == 0 { break }
            try out.write(from: buf)
        }
    }

    /// 畫面自己產生好的檔案（例如 MIDI），存到「匯出」再跳出分享
    private func saveExport(_ body: [String: Any]) -> [String: Any] {
        var saved: [URL] = []
        for f in body["files"] as? [[String: Any]] ?? [] {
            guard let name = f["name"] as? String, let b64 = f["b64"] as? String, let data = Data(base64Encoded: b64) else { continue }
            let url = st.exports.appendingPathComponent(Storage.safeName(name))
            if (try? data.write(to: url, options: .atomic)) != nil { saved.append(url) }
        }
        Presenter.share(saved)
        return Self.json(["folder": "匯出", "files": saved.map { $0.lastPathComponent }])
    }
}
