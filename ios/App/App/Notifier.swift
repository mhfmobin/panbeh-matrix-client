import UIKit
import UserNotifications

/// Message and call notifications. They're local: put up by the page while the app runs (see IOS.md).
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifier()
    private let center = UNUserNotificationCenter.current()
    /// Pressed before the page's plugin was there (a cold start).
    private var early: [(String, [String: Any])] = []
    weak var plugin: PanbehPlugin? {
        didSet {
            guard plugin != nil else { return }
            early.forEach { deliver($0.0, $0.1) }
            early = []
        }
    }

    /// The buttons, in the page's language; again whenever that changes.
    func registerCategories() {
        let reply = UNTextInputNotificationAction(identifier: "reply", title: tr("reply"), options: [], textInputButtonTitle: tr("reply"), textInputPlaceholder: tr("replyHint"))
        let read = UNNotificationAction(identifier: "read", title: tr("read"))
        let mute = UNNotificationAction(identifier: "mute", title: tr("mute"))
        let answer = UNNotificationAction(identifier: "answer", title: tr("answer"), options: [.foreground])
        let decline = UNNotificationAction(identifier: "decline", title: tr("decline"), options: [.destructive])
        center.setNotificationCategories([
            // the body where iOS hides previews: on the lock screen, until the phone knows its owner's face
            UNNotificationCategory(identifier: "message", actions: [reply, read, mute], intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: tr("new"), options: []),
            UNNotificationCategory(identifier: "call", actions: [answer, decline], intentIdentifiers: []),
        ])
    }

    func message(roomId: String, eventId: String?, title: String, body: String, ts: Double, sound: Bool) {
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.threadIdentifier = roomId
        c.categoryIdentifier = "message"
        c.sound = sound ? .default : nil
        c.userInfo = ["roomId": roomId, "eventId": eventId ?? "", "ts": ts]
        center.add(UNNotificationRequest(identifier: eventId ?? UUID().uuidString, content: c, trigger: nil))
    }

    func call(roomId: String, eventId: String, caller: String, video: Bool) {
        let c = UNMutableNotificationContent()
        c.title = caller
        c.body = tr(video ? "video" : "voice")
        c.threadIdentifier = roomId
        c.categoryIdentifier = "call"
        if #available(iOS 15.2, *) { c.sound = .defaultRingtone } else { c.sound = .default }
        c.userInfo = ["roomId": roomId, "eventId": eventId, "video": video]
        center.add(UNNotificationRequest(identifier: "call:" + roomId, content: c, trigger: nil))
    }

    func cancelCall(_ roomId: String) { center.removeDeliveredNotifications(withIdentifiers: ["call:" + roomId]) }
    func cancelAll() { center.removeAllDeliveredNotifications() }
    /// A chat's messages: all of them, one event, or those sent up to a time.
    func remove(roomId: String, where match: @escaping ([AnyHashable: Any]) -> Bool = { _ in true }) {
        center.getDeliveredNotifications { [center] all in
            center.removeDeliveredNotifications(withIdentifiers: all.map(\.request).filter {
                $0.content.categoryIdentifier == "message" && $0.content.threadIdentifier == roomId && match($0.content.userInfo)
            }.map(\.identifier))
        }
    }

    private func deliver(_ event: String, _ data: [String: Any]) {
        guard let plugin else { early.append((event, data)); return }
        plugin.notifyListeners(event, data: data, retainUntilConsumed: true) // the page may still be starting
    }

    // the page doesn't notify for the chat on screen (PanbehPlugin.showNotification), so what comes here shows
    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        defer { done() }
        let content = r.notification.request.content, info = content.userInfo
        guard r.actionIdentifier != UNNotificationDismissActionIdentifier, let roomId = info["roomId"] as? String else { return }
        let tapped = r.actionIdentifier == UNNotificationDefaultActionIdentifier
        if !tapped { // the page needs a moment to send the reply or the read receipt
            var task = UIBackgroundTaskIdentifier.invalid
            let end = { UIApplication.shared.endBackgroundTask(task); task = .invalid }
            task = UIApplication.shared.beginBackgroundTask(withName: "notification") { if task != .invalid { end() } }
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) { if task != .invalid { end() } }
        }
        if content.categoryIdentifier == "call" {
            deliver("callAction", ["action": tapped ? "open" : r.actionIdentifier, "roomId": roomId,
                                   "eventId": info["eventId"] as? String ?? "", "video": info["video"] as? Bool ?? false])
        } else if tapped {
            deliver("openRoom", ["roomId": roomId])
        } else {
            var d = ["action": r.actionIdentifier, "roomId": roomId]
            if let t = r as? UNTextInputNotificationResponse { d["text"] = t.userText }
            deliver("notifyAction", d)
        }
    }
}
