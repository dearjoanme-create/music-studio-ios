import XCTest

/// 自動操作：打開 App → 按「開始」→ 跑示範歌曲（小星星＋一鍵伴奏）→ 每一步截圖
final class SmokeTests: XCTestCase {
    override func setUp() { continueAfterFailure = true }

    @MainActor
    func testDemoSong() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-demo", "-AppleLanguages", "(zh-Hant-TW)", "-AppleLocale", "zh_TW"]
        app.launch()

        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 20), "畫面沒有出現")
        sleep(3)
        shot(app, "01-開始畫面")

        let start = web.buttons["開始"]
        XCTAssertTrue(start.waitForExistence(timeout: 20), "沒有出現「開始」按鈕")
        start.tap()
        sleep(8)   // 示範：建立旋律、一鍵伴奏、打開音符編輯器
        shot(app, "02-示範歌曲-音符編輯器")

        let close = web.buttons["✕"].firstMatch
        if close.exists { close.tap(); sleep(2) }
        shot(app, "03-音軌")

        let piano = web.buttons.matching(NSPredicate(format: "label CONTAINS '觸控鋼琴'")).firstMatch
        if piano.waitForExistence(timeout: 5) { piano.tap(); sleep(2); shot(app, "04-觸控鋼琴") }

        let magic = web.buttons["✨"].firstMatch
        if magic.waitForExistence(timeout: 5) { magic.tap(); sleep(2); shot(app, "05-一鍵伴奏視窗") }

        // 轉成橫的再看一次（iPad、iPhone 橫拿）
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(3)
        shot(app, "06-橫向")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
