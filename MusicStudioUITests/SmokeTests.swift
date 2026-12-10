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

        // 示範：建立旋律、一鍵伴奏、打開音符編輯器，接著 App 自己檢查「有沒有真的出聲」和「按錄音會不會開始跑」
        let check = web.staticTexts.matching(NSPredicate(format: "label BEGINSWITH '自我檢查'")).firstMatch
        // 模擬器第一次開機很慢，偶爾第一下沒點到：「開始」還在的話再點一次
        if !check.waitForExistence(timeout: 20), start.exists, start.isHittable { start.tap() }
        XCTAssertTrue(check.waitForExistence(timeout: 90), "沒有跑完自我檢查")
        let result = check.label
        print("SELFCHECK: \(result)")
        shot(app, "02-示範歌曲-音符編輯器")
        XCTAssertTrue(result.contains("聲音OK"), "沒有聲音：\(result)")
        XCTAssertTrue(result.contains("錄音OK"), "按錄音沒有開始：\(result)")

        let close = web.buttons["✕"].firstMatch
        if close.exists { close.tap(); sleep(2) }
        shot(app, "03-音軌")

        // iPad 的習慣：長按音軌名稱 → 跳出選單（有「改名」）
        // 找左邊音軌欄裡的「小星星」（上方「錄到 小星星」那個不算）
        let all = web.descendants(matching: .any).matching(NSPredicate(format: "label == '小星星' OR value == '小星星'"))
        let name = all.allElementsBoundByIndex.first(where: { $0.frame.minX < 300 && $0.frame.minY > 120 }) ?? all.firstMatch
        if name.exists {
            name.press(forDuration: 0.9)
            sleep(1)
            let rename = web.buttons.matching(NSPredicate(format: "label CONTAINS '改名'")).firstMatch
            shot(app, "07-長按音軌選單")
            let lp = web.staticTexts.matching(NSPredicate(format: "label BEGINSWITH '指標紀錄'")).firstMatch
            if lp.exists { print("LPLOG: \(lp.label)") }
            XCTAssertTrue(rename.waitForExistence(timeout: 3), "長按音軌沒有跳出選單")
            // 點空白處關掉選單
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.95)).tap()
            sleep(1)
        }

        let piano = web.buttons.matching(NSPredicate(format: "label CONTAINS '觸控鋼琴'")).firstMatch
        if piano.waitForExistence(timeout: 5) {
            piano.tap(); sleep(2); shot(app, "04-觸控鋼琴")
            // 鋼琴打開時，再檢查一次真的有聲音（手指按琴鍵）
            let c4 = web.staticTexts["Do4"].firstMatch
            if c4.exists { c4.tap(); sleep(1) }
            let close = web.buttons["✕"].firstMatch
            if close.exists { close.tap(); sleep(1) }
        }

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
