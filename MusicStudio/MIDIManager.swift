import CoreMIDI
import WebKit

/// MIDI 鍵盤：USB-C 插線、藍牙鋼琴都會自動連上，彈的音直接送進畫面
final class MIDIManager {
    static let shared = MIDIManager()
    weak var webView: WKWebView?
    private var client = MIDIClientRef()
    private var port = MIDIPortRef()
    private var started = false

    func start() {
        guard !started else { return }
        started = true
        MIDIClientCreateWithBlock("AI 編曲工作室" as CFString, &client) { [weak self] _ in
            // 插上、拔掉、藍牙連上：重新連接所有鍵盤
            DispatchQueue.main.async { self?.connectAll() }
        }
        MIDIInputPortCreateWithProtocol(client, "輸入" as CFString, ._1_0, &port) { [weak self] list, _ in
            self?.handle(list)
        }
        connectAll()
    }

    func connectAll() {
        for i in 0..<MIDIGetNumberOfSources() {
            MIDIPortConnectSource(port, MIDIGetSource(i), nil)
        }
    }

    /// 目前連著的鍵盤名稱
    var inputNames: [String] {
        (0..<MIDIGetNumberOfSources()).compactMap { i in
            var name: Unmanaged<CFString>?
            guard MIDIObjectGetStringProperty(MIDIGetSource(i), kMIDIPropertyDisplayName, &name) == noErr,
                  let n = name?.takeRetainedValue() else { return nil }
            return n as String
        }
    }

    private func handle(_ list: UnsafePointer<MIDIEventList>) {
        var msgs: [String] = []
        for packet in list.unsafeSequence() {
            let count = Int(packet.pointee.wordCount)
            withUnsafeBytes(of: packet.pointee.words) { raw in
                let words = raw.bindMemory(to: UInt32.self)
                for i in 0..<min(count, words.count) {
                    let w = words[i]
                    guard (w >> 28) == 0x2 else { continue }          // MIDI 1.0 的一般訊息
                    let status = UInt8((w >> 16) & 0xF0)
                    let d1 = Int((w >> 8) & 0x7F), d2 = Int(w & 0x7F)
                    switch status {
                    case 0x90 where d2 > 0: msgs.append("{\"t\":\"on\",\"n\":\(d1),\"v\":\(d2)}")
                    case 0x90, 0x80: msgs.append("{\"t\":\"off\",\"n\":\(d1),\"v\":0}")
                    case 0xB0 where d1 == 64: msgs.append("{\"t\":\"pedal\",\"v\":\(d2)}")
                    default: break
                    }
                }
            }
        }
        guard !msgs.isEmpty else { return }
        let js = msgs.map { "window.__studioMidi && window.__studioMidi(\($0));" }.joined()
        DispatchQueue.main.async { [weak self] in self?.webView?.evaluateJavaScript(js) }
    }
}
