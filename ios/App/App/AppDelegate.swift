import UIKit
import Capacitor
import UserNotifications

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // before launch ends, or the tap that started the app is lost
        UNUserNotificationCenter.current().delegate = Notifier.shared
        Notifier.shared.registerCategories()
        Backup.exclude()
        // copies of picked and shared files from earlier runs
        try? FileManager.default.removeItem(at: Files.scratch)
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration", sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
