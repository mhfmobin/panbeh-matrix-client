import Foundation

/// What was shared with Panbeh, on its way from the share sheet (ShareController) to the app: a folder only the two of them
/// can read. Each share is a folder with share.json and the files, and is gone as soon as the app has taken it.
enum Inbox {
    struct Share: Codable {
        struct File: Codable { var path: String, name: String, type: String }
        var text = "", files: [File] = []
    }

    /// The app's identifier, also from inside the extension.
    static let app = Bundle.main.object(forInfoDictionaryKey: "PanbehApp") as? String ?? ""
    /// Opens the app after a share. "matrix:" could open another Matrix app.
    static let link = app + ".share"

    static var dir: URL? {
        guard var d = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + app)?.appendingPathComponent("inbox", isDirectory: true),
              (try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)) != nil else { return nil }
        var v = URLResourceValues()
        v.isExcludedFromBackup = true
        try? d.setResourceValues(v)
        return d
    }

    /// The folder has another name until everything is in it, so the app never takes half a share.
    static func open() throws -> URL {
        guard let dir else { throw CocoaError(.fileWriteNoPermission) }
        let d = dir.appendingPathComponent(UUID().uuidString + ".part", isDirectory: true)
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }
    static func close(_ part: URL, _ share: Share) throws {
        try JSONEncoder().encode(share).write(to: part.appendingPathComponent("share.json"))
        try FileManager.default.moveItem(at: part, to: part.deletingPathExtension())
    }

    /// Hands over the finished shares, then empties the inbox. A share broken off (the sheet was closed) goes after an hour.
    static func take(_ each: (URL, Share) -> Void) {
        let fm = FileManager.default
        guard let dir, let all = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.creationDateKey]) else { return }
        let made = { (u: URL) in (try? u.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? .distantPast }
        for d in all.sorted(by: { made($0) < made($1) }) {
            if d.pathExtension == "part" { if -made(d).timeIntervalSinceNow < 3600 { continue } }
            else if let j = try? Data(contentsOf: d.appendingPathComponent("share.json")), let s = try? JSONDecoder().decode(Share.self, from: j) { each(d, s) }
            try? fm.removeItem(at: d)
        }
    }
}
