import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    /// Hides the chats in the app switcher while the app lock asks for it (PanbehPlugin.setSecure).
    private var cover: UIView?
    private var grace = UIBackgroundTaskIdentifier.invalid
    private var left: Date?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: scene)
        w.rootViewController = RootController()
        w.makeKeyAndVisible()
        window = w
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: options)
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        takeShare() // already on the screen, beside the app it came from
        SceneDelegateProxy.shared.scene(scene, openURLContexts: contexts)
    }

    func scene(_ scene: UIScene, continue activity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: activity)
    }

    func sceneWillResignActive(_ scene: UIScene) {
        panbeh?.looking(false)
        guard Prefs.secure, cover == nil, let window else { return }
        let v = UIVisualEffectView(effect: UIBlurEffect(style: .systemThickMaterial))
        v.frame = window.bounds
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        window.addSubview(v)
        cover = v
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        cover?.removeFromSuperview()
        cover = nil
        panbeh?.looking(true)
        takeShare()
    }

    private var panbeh: PanbehPlugin? { (window?.rootViewController as? RootController)?.page.panbeh }
    private func takeShare() { panbeh?.takeShare() }

    /// The seconds iOS allows after leaving: a send finishes, and a message that comes right then still notifies.
    func sceneDidEnterBackground(_ scene: UIScene) {
        Backup.exclude()
        left = Date()
        guard grace == .invalid else { return }
        grace = UIApplication.shared.beginBackgroundTask(withName: "sync") { [weak self] in self?.endGrace() }
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        endGrace()
        if let left, -left.timeIntervalSinceNow > 10 { panbeh?.kick() }
        left = nil
    }

    private func endGrace() {
        guard grace != .invalid else { return }
        UIApplication.shared.endBackgroundTask(grace)
        grace = .invalid
    }
}
