import Foundation
import CryptoKit
import Security

/// What the page told us and we need before it has loaded.
enum Prefs {
    private static let d = UserDefaults.standard
    static var lang: String {
        get { d.string(forKey: "lang") ?? (Locale.preferredLanguages.first?.hasPrefix("en") == true ? "en" : "fa") }
        set { d.set(newValue, forKey: "lang") }
    }
    static var secure: Bool {
        get { d.bool(forKey: "secure") }
        set { d.set(newValue, forKey: "secure") }
    }
}

/// The few words iOS shows for us, in the page's language (which can differ from the phone's).
func tr(_ key: String) -> String { (Prefs.lang == "en" ? en : fa)[key] ?? key }
private let en = [
    "reply": "Reply", "replyHint": "Message", "read": "Mark as read", "mute": "Mute for 8 hours",
    "answer": "Answer", "decline": "Decline", "voice": "Incoming voice call", "video": "Incoming video call", "new": "New message", "format": "Formatting",
]
private let fa = [
    "reply": "پاسخ", "replyHint": "پیام", "read": "خوانده شد", "mute": "بی‌صدا ۸ ساعت",
    "answer": "پاسخ دادن", "decline": "رد کردن", "voice": "تماس صوتی ورودی", "video": "تماس تصویری ورودی", "new": "پیام تازه", "format": "قالب‌بندی",
]

/// Keeps everything the app stores out of iCloud and computer backups, like Android's allowBackup="false": the login, the
/// encryption keys, the saved chats and the files. The mark sits on the folders, which WebKit and the system may make
/// anew, so it's set at every start and every time the app is left.
enum Backup {
    static func exclude() {
        let fm = FileManager.default
        // there before WebKit writes its first byte
        let web = fm.urls(for: .libraryDirectory, in: .userDomainMask)[0].appendingPathComponent("WebKit", isDirectory: true)
        try? fm.createDirectory(at: web, withIntermediateDirectories: true)
        for dir in [FileManager.SearchPathDirectory.libraryDirectory, .documentDirectory] {
            let root = fm.urls(for: dir, in: .userDomainMask)[0]
            for url in [root] + ((try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []) { exclude(url) }
        }
    }
    static func exclude(_ url: URL) {
        var url = url, v = URLResourceValues()
        v.isExcludedFromBackup = true
        try? url.setResourceValues(v)
    }
}

/// Seals the key of the saved chats (src/cacheKey.ts) with one in the Keychain, which stays on this device.
enum ChatKey {
    private static let query: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword, kSecAttrService: "ir.panbeh.app", kSecAttrAccount: "chat-key",
    ]

    private static func key(create: Bool) -> SymmetricKey? {
        var out: CFTypeRef?
        let s = SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &out)
        if s == errSecSuccess, let d = out as? Data { return SymmetricKey(data: d) }
        // only when there is none: another error (still locked after a restart) mustn't replace a key that's in use
        guard create, s == errSecItemNotFound else { return nil }
        let k = SymmetricKey(size: .bits256)
        let add = query.merging([
            kSecValueData: k.withUnsafeBytes { Data($0) }, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]) { $1 }
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess ? k : nil
    }

    static func wrap(_ raw: String?) -> String? {
        guard let d = raw.flatMap({ Data(base64Encoded: $0) }), let k = key(create: true) else { return nil }
        return try? AES.GCM.seal(d, using: k).combined?.base64EncodedString()
    }

    static func unwrap(_ data: String?) -> String? {
        guard let d = data.flatMap({ Data(base64Encoded: $0) }), let k = key(create: false), let box = try? AES.GCM.SealedBox(combined: d) else { return nil }
        return try? AES.GCM.open(box, using: k).base64EncodedString()
    }
}
