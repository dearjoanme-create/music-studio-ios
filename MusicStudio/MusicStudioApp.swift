import SwiftUI
import AVFoundation

/// AI 編曲工作室（iPad／iPhone 版）
/// 畫面沿用電腦版的網頁程式（放在 Web 資料夾），電腦版用 Python 做的「後台」改由這裡的 Swift 程式處理。
@main
struct MusicStudioApp: App {
    init() {
        // 像一般音樂 App：靜音開關打開也有聲音
        let s = AVAudioSession.sharedInstance()
        try? s.setCategory(.playback, mode: .default, options: [])
        try? s.setActive(true)
        MIDIManager.shared.start()
    }

    var body: some Scene {
        WindowGroup {
            StudioWebView()
                .ignoresSafeArea()
                .background(Color(red: 0.07, green: 0.075, blue: 0.09))
                .preferredColorScheme(.dark)
                .statusBarHidden(false)
        }
    }
}
