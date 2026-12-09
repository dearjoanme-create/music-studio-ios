# AI 編曲工作室（iPad 版）

> 目前只支援 iPad。iPhone 版面還不合適，之後再做（手機版面的網頁程式先保留）。

和 Windows 版共用同一套畫面（`MusicStudio/Web`，從電腦版的 `app/static` 複製過來），
電腦版用 Python 做的後台，在這裡改由 Swift 原生程式處理：

| 檔案 | 做什麼 |
|---|---|
| `StudioWebView.swift` | 裝畫面的網頁視窗；`studio://app/` 由 App 自己提供檔案 |
| `ApiBridge.swift` | 回答畫面的 `/api/...`：歌曲存檔、設定、樂器音色、匯出 |
| `Storage.swift` | 檔案放哪裡：「檔案」App › AI 編曲工作室 › 歌曲／匯出 |
| `MIDIManager.swift` | USB-C、藍牙 MIDI 鍵盤（CoreMIDI） |
| `Presenter.swift` | 分享檔案、藍牙鋼琴配對畫面 |
| `Web/js/ios-shim.js` | 網頁端的轉接層（電腦版裡不會啟動） |
| `Web/js/touch.js` | 觸控：一指捲動、兩指縮放、長按 |

## 雲端編譯
- 每次推到 `main` 會自動編譯，並在 iPad 模擬器跑示範歌曲、檢查真的有聲音和錄音會開始、截圖（存到 `screenshots` 分支）。
  手動執行時可以勾「改在 iPad 上測試」。
- 「TestFlight」流程：手動執行，會打包並上傳到 App Store Connect。
  需要的四個 Secrets：`APPLE_TEAM_ID`、`ASC_KEY_ID`、`ASC_ISSUER_ID`、`ASC_KEY_P8`。

## 第一輪還沒有的功能（下一輪加入）
麥克風錄音軌、哼唱轉音符、偵測速度、匯入音檔、匯出樂譜 MusicXML、Gemini（AI 寫前奏）。
