from pathlib import Path

path = Path("ios/App/App/AppDelegate.swift")
source = path.read_text(encoding="utf-8")
if "capacitorDidRegisterForRemoteNotifications" in source:
    raise SystemExit(0)

methods = """
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        NotificationCenter.default.post(
            name: Notification.Name("didReceiveRemoteNotification"),
            object: completionHandler,
            userInfo: userInfo
        )
    }
"""
position = source.rfind("}")
if position < 0:
    raise SystemExit("AppDelegate.swift has no closing class brace")
path.write_text(source[:position] + methods + source[position:], encoding="utf-8")
