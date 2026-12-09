import Foundation

/// 存檔的地方：
/// - 「檔案」App › 我的 iPad › AI 編曲工作室 › 歌曲／匯出（使用者看得到、可以備份）
/// - 設定、樂器音色放在 App 內部
final class Storage {
    static let shared = Storage()
    let fm = FileManager.default
    let docs: URL
    let projects: URL
    let exports: URL
    let support: URL
    let samples: URL
    let trash: URL

    private init() {
        docs = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
        projects = docs.appendingPathComponent("歌曲", isDirectory: true)
        exports = docs.appendingPathComponent("匯出", isDirectory: true)
        support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Studio", isDirectory: true)
        samples = support.appendingPathComponent("samples", isDirectory: true)
        trash = support.appendingPathComponent("trash", isDirectory: true)
        for d in [projects, exports, support, samples, trash] { try? fm.createDirectory(at: d, withIntermediateDirectories: true) }
    }

    // ---------------------------------------------------------------- 設定
    static let defaultSettings: [String: Any] = [
        "audio_input_id": "", "midi_input": "", "latency_ms": 0, "count_in": true, "metronome": true,
        "metro_mode": "both", "metro_playback": false, "metro_volume": 0.6, "headphone_reminder": true,
        "ripple": false, "typing_long": false, "gemini_api_key": "", "gemini_model": "gemini-3.5-flash",
        "show_curve": false, "roll_follow": true, "auto_quant": false, "quant_grid": "auto",
        "quant_strength": 1, "quant_cleanup": true,
    ]
    var settingsURL: URL { support.appendingPathComponent("settings.json") }

    func settings() -> [String: Any] {
        var s = Self.defaultSettings
        if let d = try? Data(contentsOf: settingsURL), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
            for (k, v) in j { s[k] = v }
        }
        return s
    }

    func saveSettings(_ patch: [String: Any]) -> [String: Any] {
        var s = settings()
        for (k, v) in patch { s[k] = v }
        if let d = try? JSONSerialization.data(withJSONObject: s) { try? d.write(to: settingsURL, options: .atomic) }
        return s
    }

    // ---------------------------------------------------------------- 歌曲
    static func safeId(_ s: String) -> Bool { !s.isEmpty && s.range(of: "^[A-Za-z0-9_\\-]+$", options: .regularExpression) != nil }

    func projectDir(_ pid: String) -> URL? { Self.safeId(pid) ? projects.appendingPathComponent(pid, isDirectory: true) : nil }

    func listProjects() -> [[String: Any]] {
        let dirs = (try? fm.contentsOfDirectory(at: projects, includingPropertiesForKeys: nil)) ?? []
        var out: [[String: Any]] = []
        for d in dirs {
            let f = d.appendingPathComponent("project.json")
            guard let data = try? Data(contentsOf: f),
                  let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
            let mtime = ((try? fm.attributesOfItem(atPath: f.path))?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
            out.append(["id": d.lastPathComponent, "name": j["name"] as? String ?? d.lastPathComponent, "mtime": mtime])
        }
        return out.sorted { ($0["mtime"] as? Double ?? 0) > ($1["mtime"] as? Double ?? 0) }
    }

    func createProject(name: String) -> String {
        let f = DateFormatter(); f.dateFormat = "yyyyMMdd_HHmmss"; f.locale = Locale(identifier: "en_US_POSIX")
        let pid = f.string(from: Date()) + "_" + String(UUID().uuidString.prefix(4)).lowercased()
        let d = projects.appendingPathComponent(pid, isDirectory: true)
        try? fm.createDirectory(at: d.appendingPathComponent("audio"), withIntermediateDirectories: true)
        let proj: [String: Any] = ["name": String(name.prefix(60)), "bpm": 90, "timeSig": [4, 4], "tracks": [], "created": Date().timeIntervalSince1970]
        if let data = try? JSONSerialization.data(withJSONObject: proj) { try? data.write(to: d.appendingPathComponent("project.json"), options: .atomic) }
        return pid
    }

    func readProject(_ pid: String) -> Data? {
        guard let d = projectDir(pid) else { return nil }
        return (try? Data(contentsOf: d.appendingPathComponent("project.json")))
            ?? (try? Data(contentsOf: d.appendingPathComponent("project.json.bak")))
    }

    func writeProject(_ pid: String, _ body: Data) -> Bool {
        guard let d = projectDir(pid), (try? JSONSerialization.jsonObject(with: body)) != nil else { return false }
        try? fm.createDirectory(at: d.appendingPathComponent("audio"), withIntermediateDirectories: true)
        let f = d.appendingPathComponent("project.json")
        if fm.fileExists(atPath: f.path) {
            let bak = d.appendingPathComponent("project.json.bak")
            try? fm.removeItem(at: bak)
            try? fm.copyItem(at: f, to: bak)
        }
        return (try? body.write(to: f, options: .atomic)) != nil
    }

    func deleteProject(_ pid: String) {
        guard let d = projectDir(pid) else { return }
        let to = trash.appendingPathComponent("\(pid)_\(Int(Date().timeIntervalSince1970))")
        try? fm.moveItem(at: d, to: to)
    }

    func audioFile(_ pid: String, _ name: String) -> URL? {
        guard let d = projectDir(pid), !name.contains("/"), !name.hasPrefix(".") else { return nil }
        return d.appendingPathComponent("audio").appendingPathComponent(name)
    }

    // ---------------------------------------------------------------- 樂器音色（第一次用到時下載，之後不用網路）
    static let sampleURLs = [
        "https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM/%@-mp3.js",
        "https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/FluidR3_GM/%@-mp3.js",
    ]

    func sample(_ name: String) async -> Data? {
        guard name.range(of: "^[a-z0-9_]+$", options: .regularExpression) != nil else { return nil }
        let f = samples.appendingPathComponent("\(name)-mp3.js")
        if let d = try? Data(contentsOf: f), d.count > 1000 { return d }
        for pattern in Self.sampleURLs {
            guard let url = URL(string: String(format: pattern, name)) else { continue }
            var req = URLRequest(url: url); req.timeoutInterval = 40
            if let (data, resp) = try? await URLSession.shared.data(for: req),
               (resp as? HTTPURLResponse)?.statusCode == 200, data.count > 1000 {
                try? data.write(to: f, options: .atomic)
                return data
            }
        }
        return nil
    }

    // ---------------------------------------------------------------- 匯出
    func exportFolder() -> URL { exports }

    static func safeName(_ s: String) -> String {
        let bad = CharacterSet(charactersIn: "\\/:*?\"<>|\n\r\t")
        let t = s.components(separatedBy: bad).joined(separator: "_").trimmingCharacters(in: .whitespaces)
        return t.isEmpty ? "未命名" : String(t.prefix(80))
    }
}
