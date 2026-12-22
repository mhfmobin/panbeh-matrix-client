import UIKit
import AuthenticationServices
import Capacitor
import LocalAuthentication
import Network
import UserNotifications

/// The page's side is src/native.ts; Android's twin is PanbehPlugin.java. What a phone can't do on iOS (background
/// service, battery exemption, self-update, Bazaar) isn't here, and the page doesn't offer it.
@objc(PanbehPlugin)
public class PanbehPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "PanbehPlugin"
    public let jsName = "Panbeh"
    public let pluginMethods: [CAPPluginMethod] = [
        "showNotification", "cancel", "unnotify", "readUpTo", "cancelAll", "openNotifySettings", "requestNotifyPermission", "status",
        "startService", "stopService", "syncState", "log",
        "takeLaunchRoom", "takeLaunchLink", "takeLaunchCall", "takeLaunchShare",
        "showCall", "cancelCall", "callActive", "setSpeaker", "audioRoutes", "setAudioRoute", "setPip", "holdIme", "slideIme", "ownSelMenu", "keepScreenOn",
        "saveOpen", "saveChunk", "saveClose", "saveAbort", "shareOpen", "shareClose", "openFile",
        "pickImages", "pickCamera", "clipboardImage",
        "biometricAvailable", "biometricUnlock", "setSecure", "metered", "wrapKey", "unwrapKey", "setLanguage", "fontScale", "openAuth",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    /// See RootController.
    private(set) var holdIme = false, slideIme = false
    private let audio = CallAudio()
    private let network = NWPathMonitor()
    private var auth: ASWebAuthenticationSession?
    private var callRoom = ""
    let files = Files()

    override public func load() {
        network.pathUpdateHandler = { [weak self] p in
            let via = p.status == .satisfied ? p.availableInterfaces.first?.name : nil
            DispatchQueue.main.async { self?.networkIs(via) }
        }
        network.start(queue: .global(qos: .utility))
        audio.onRoutes = { [weak self] in guard let self else { return }; self.notifyListeners("audioRoutes", data: self.audio.routes()) }
        audio.onHold = { [weak self] held in
            guard let self else { return }
            self.notifyListeners("callAction", data: ["action": held ? "hold" : "unhold", "roomId": self.callRoom, "eventId": "", "video": false])
        }
        NotificationCenter.default.addObserver(self, selector: #selector(opened), name: .capacitorOpenURL, object: nil)
        Notifier.shared.plugin = self
    }

    private var via: String?
    /// Another network (Wi-Fi to cellular, or back after none): what was asked on the old one never gets its answer.
    private func networkIs(_ now: String?) {
        guard let now, now != via else { return }
        if via != nil { kick() }
        via = now
    }

    /// Tells the page to connect again now (src/matrix.ts), as Android's service does. WebKit doesn't say that a connection
    /// died while the app slept: new messages came only once the request had timed out, up to two minutes later.
    /// Whether the app is in use. A locked screen shows the page hidden only some 5 s later: messages coming in then were marked read.
    func looking(_ on: Bool) { bridge?.webView?.evaluateJavaScript("window.panbehLooking?.(\(on))") }
    func kick() { bridge?.webView?.evaluateJavaScript("window.panbehKick?.(true)") }

    /// matrix: links opened with the app.
    @objc private func opened(_ n: Notification) {
        guard let url = (n.object as? [String: Any])?["url"] as? URL, url.scheme?.lowercased() == "matrix" else { return }
        notifyListeners("openLink", data: ["link": url.absoluteString], retainUntilConsumed: true)
    }

    /// "Share with Panbeh" (Share/): the page asks for the chat. Kept until the page listens, if it's still loading.
    func takeShare() {
        var texts: [String] = [], files: [[String: Any]] = []
        Inbox.take { dir, s in
            if !s.text.isEmpty { texts.append(s.text) }
            for f in s.files {
                guard let to = try? Files.fresh(f.name), (try? FileManager.default.moveItem(at: dir.appendingPathComponent(f.path), to: to)) != nil else { continue }
                files.append(Files.entry(to, type: f.type))
            }
        }
        guard !texts.isEmpty || !files.isEmpty else { return }
        notifyListeners("share", data: ["text": texts.joined(separator: "\n"), "files": files], retainUntilConsumed: true)
    }

    // ---------- notifications ----------

    @objc func showNotification(_ call: CAPPluginCall) {
        guard let room = call.getString("roomId") else { return call.reject("roomId required") }
        let open = call.getString("openRoom"), id = call.getString("eventId"), title = call.getString("title", ""), body = call.getString("body", "")
        let ts = call.getDouble("ts") ?? 0, sound = call.getBool("sound", true)
        DispatchQueue.main.async {
            // not for the chat being looked at
            if !(UIApplication.shared.applicationState == .active && open == room) {
                Notifier.shared.message(roomId: room, eventId: id, title: title, body: body, ts: ts, sound: sound)
            }
            call.resolve()
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        Notifier.shared.remove(roomId: call.getString("roomId", ""))
        call.resolve()
    }

    @objc func unnotify(_ call: CAPPluginCall) {
        let id = call.getString("eventId", "")
        Notifier.shared.remove(roomId: call.getString("roomId", "")) { $0["eventId"] as? String == id }
        call.resolve()
    }

    @objc func readUpTo(_ call: CAPPluginCall) {
        let ts = call.getDouble("ts") ?? 0
        Notifier.shared.remove(roomId: call.getString("roomId", "")) { ($0["ts"] as? Double ?? .infinity) <= ts }
        call.resolve()
    }

    @objc func cancelAll(_ call: CAPPluginCall) {
        Notifier.shared.cancelAll()
        call.resolve()
    }

    @objc func openNotifySettings(_ call: CAPPluginCall) {
        var s = UIApplication.openSettingsURLString
        if #available(iOS 16, *) { s = UIApplication.openNotificationSettingsURLString }
        DispatchQueue.main.async { UIApplication.shared.open(URL(string: s)!) }
        call.resolve()
    }

    private func permission(_ done: @escaping (String) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { s in
            done(s.authorizationStatus == .denied ? "denied" : s.authorizationStatus == .notDetermined ? "default" : "granted")
        }
    }

    @objc func requestNotifyPermission(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { [weak self] _, _ in
            self?.permission { call.resolve(["permission": $0]) }
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        permission { call.resolve(["permission": $0, "service": false, "batteryOptimized": false, "fullScreen": true, "interval": 0]) }
    }

    // no background service on iOS
    @objc func startService(_ call: CAPPluginCall) { call.resolve() }
    @objc func stopService(_ call: CAPPluginCall) { call.resolve() }
    @objc func syncState(_ call: CAPPluginCall) { call.resolve() }
    @objc func log(_ call: CAPPluginCall) {
        CAPLog.print("[panbeh]", call.getString("msg", ""))
        call.resolve()
    }

    // what started the app waits in the event itself until the page listens (retainUntilConsumed)
    @objc func takeLaunchRoom(_ call: CAPPluginCall) { call.resolve([:]) }
    @objc func takeLaunchLink(_ call: CAPPluginCall) { call.resolve([:]) }
    @objc func takeLaunchCall(_ call: CAPPluginCall) { call.resolve([:]) }
    @objc func takeLaunchShare(_ call: CAPPluginCall) { call.resolve([:]) }

    // ---------- calls ----------

    @objc func showCall(_ call: CAPPluginCall) {
        guard let room = call.getString("roomId"), let event = call.getString("eventId") else { return call.reject("roomId and eventId required") }
        Notifier.shared.call(roomId: room, eventId: event, caller: call.getString("caller", ""), video: call.getBool("video", false))
        call.resolve()
    }

    @objc func cancelCall(_ call: CAPPluginCall) {
        Notifier.shared.cancelCall(call.getString("roomId", ""))
        call.resolve()
    }

    @objc func callActive(_ call: CAPPluginCall) {
        if let room = call.getString("roomId") { callRoom = room }
        audio.set(on: call.getBool("on", false), video: call.getBool("video", false))
        call.resolve()
    }

    /// The message box has the focus. Android puts the page's menu in the place of the system's; here the system's stays.
    @objc func ownSelMenu(_ call: CAPPluginCall) {
        let on = call.getBool("on", false)
        DispatchQueue.main.async { (self.bridge?.viewController as? PageController)?.formats = on }
        call.resolve()
    }

    /// A call with video, or in a group, is on the screen.
    @objc func keepScreenOn(_ call: CAPPluginCall) {
        let on = call.getBool("on", false)
        DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = on }
        call.resolve()
    }

    @objc func setSpeaker(_ call: CAPPluginCall) {
        audio.speaker(call.getBool("on", false))
        call.resolve()
    }

    @objc func audioRoutes(_ call: CAPPluginCall) { call.resolve(audio.routes()) }

    @objc func setAudioRoute(_ call: CAPPluginCall) {
        audio.route(call.getInt("id", -1))
        call.resolve()
    }

    /// iOS moves a playing video to picture-in-picture by itself.
    @objc func setPip(_ call: CAPPluginCall) { call.resolve() }

    // ---------- keyboard ----------

    @objc func holdIme(_ call: CAPPluginCall) {
        let on = call.getBool("on", false)
        DispatchQueue.main.async { self.holdIme = on; call.resolve() }
    }

    @objc func slideIme(_ call: CAPPluginCall) {
        let on = call.getBool("on", false)
        DispatchQueue.main.async { self.slideIme = on; call.resolve() }
    }

    // ---------- app lock and settings ----------

    @objc func biometricAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)])
    }

    @objc func biometricUnlock(_ call: CAPPluginCall) {
        let c = LAContext()
        c.localizedFallbackTitle = "" // the lock screen's own PIN is the fallback
        c.localizedCancelTitle = call.getString("cancel")
        c.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: call.getString("title", "Panbeh")) { ok, _ in call.resolve(["ok": ok]) }
    }

    /// Hides the app in the app switcher (SceneDelegate). iOS doesn't let an app block screenshots.
    @objc func setSecure(_ call: CAPPluginCall) {
        Prefs.secure = call.getBool("on", false)
        call.resolve()
    }

    @objc func metered(_ call: CAPPluginCall) { call.resolve(["metered": network.currentPath.isExpensive]) }
    @objc func wrapKey(_ call: CAPPluginCall) { call.resolve(["data": ChatKey.wrap(call.getString("raw")) ?? NSNull()]) }
    @objc func unwrapKey(_ call: CAPPluginCall) { call.resolve(["raw": ChatKey.unwrap(call.getString("data")) ?? NSNull()]) }

    @objc func setLanguage(_ call: CAPPluginCall) {
        Prefs.lang = call.getString("lang", "fa")
        DispatchQueue.main.async {
            Notifier.shared.registerCategories()
            (self.bridge?.viewController as? PageController)?.updateEdge()
        }
        call.resolve()
    }

    /// The phone's text size, up to 2× as on Android.
    @objc func fontScale(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(["scale": min(2, UIFontMetrics(forTextStyle: .body).scaledValue(for: 100) / 100)]) }
    }

    // ---------- OAuth login ----------

    /// The server's login page in the system's sheet, where saved passwords and passkeys work. It comes back through
    /// ir.panbeh.app:/oauth, which only this sheet hears; the page is then loaded with the code, as a browser would.
    /// Resolves { cancelled }.
    @objc func openAuth(_ call: CAPPluginCall) {
        guard let url = URL(string: call.getString("url", "")), url.scheme == "https" || url.scheme == "http" else { return call.reject("bad url") }
        DispatchQueue.main.async { [self] in
            let s = ASWebAuthenticationSession(url: url, callbackURLScheme: "ir.panbeh.app") { [weak self] back, error in
                self?.auth = nil
                if let back, let query = URLComponents(url: back, resolvingAgainstBaseURL: false)?.percentEncodedQuery, let bridge = self?.bridge,
                   let page = URL(string: bridge.config.serverURL.absoluteString + "/?" + query) {
                    call.resolve(["cancelled": false])
                    _ = bridge.webView?.load(URLRequest(url: page))
                } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    call.resolve(["cancelled": true])
                } else {
                    call.reject(error?.localizedDescription ?? "login failed")
                }
            }
            s.prefersEphemeralWebBrowserSession = true // nothing of the login stays in Safari, or in its iCloud sync
            s.presentationContextProvider = self
            auth = s
            if !s.start() { call.reject("can't open the login page") }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

}
