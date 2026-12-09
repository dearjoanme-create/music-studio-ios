import UIKit
import CoreAudioKit

/// 跳出系統畫面：分享檔案、配對藍牙鋼琴
enum Presenter {
    static var top: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.flatMap { $0.windows }.first { $0.isKeyWindow } ?? scenes.first?.windows.first
        var vc = window?.rootViewController
        while let p = vc?.presentedViewController { vc = p }
        return vc
    }

    /// 分享／存到「檔案」：LINE、AirDrop、存到 iCloud 雲碟都在這裡
    static func share(_ urls: [URL]) {
        DispatchQueue.main.async {
            guard let top, !urls.isEmpty else { return }
            let vc = UIActivityViewController(activityItems: urls, applicationActivities: nil)
            if let pop = vc.popoverPresentationController {
                pop.sourceView = top.view
                pop.sourceRect = CGRect(x: top.view.bounds.midX, y: 60, width: 1, height: 1)
                pop.permittedArrowDirections = [.up]
            }
            top.present(vc, animated: true)
        }
    }

    /// iOS 內建的藍牙 MIDI 配對畫面
    static func showBluetoothPairing() {
        DispatchQueue.main.async {
            guard let top else { return }
            let bt = CABTMIDICentralViewController()
            bt.title = "配對藍牙鋼琴"
            let nav = UINavigationController(rootViewController: bt)
            bt.navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { _ in
                nav.dismiss(animated: true)
                MIDIManager.shared.connectAll()
            })
            nav.modalPresentationStyle = .formSheet
            top.present(nav, animated: true)
        }
    }
}
