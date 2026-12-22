import UIKit
import UniformTypeIdentifiers

/// Panbeh in the share sheet: copies what's shared into the Inbox and opens the app, which asks for the chat. It sends nothing
/// itself: it has no login and no keys.
final class ShareController: UIViewController {
    private var part: URL?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let spin = UIActivityIndicatorView(style: .large)
        spin.startAnimating()
        spin.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spin)
        NSLayoutConstraint.activate([spin.centerXAnchor.constraint(equalTo: view.centerXAnchor), spin.centerYAnchor.constraint(equalTo: view.centerYAnchor)])
        Task { await run() }
    }

    /// The sheet was closed before the files were ready.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if let part { try? FileManager.default.removeItem(at: part) }
    }

    private func run() async {
        do {
            let dir = try Inbox.open()
            part = dir
            var share = Inbox.Share(), texts: [String] = [], n = 0
            for item in extensionContext?.inputItems as? [NSExtensionItem] ?? [] {
                for p in item.attachments ?? [] {
                    n += 1
                    switch await read(p, into: dir.appendingPathComponent(String(n), isDirectory: true)) {
                    case .text(let t): texts.append(t)
                    case .file(let url):
                        let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? ""
                        share.files.append(.init(path: "\(n)/\(url.lastPathComponent)", name: url.lastPathComponent, type: type))
                    case nil: break
                    }
                }
                // a caption, or a page's title; for shared text it's the same text again
                if let c = item.attributedContentText?.string, !c.isEmpty, !texts.contains(where: { $0.contains(c) }) { texts.insert(c, at: 0) }
            }
            share.text = texts.joined(separator: "\n")
            guard !share.text.isEmpty || !share.files.isEmpty else { throw CocoaError(.fileReadUnknown) }
            try Inbox.close(dir, share)
            part = nil
            if await openApp() { finish() } else { say("در پنبه منتظر است: برنامه را باز کنید و چت را انتخاب کنید.", "It's waiting in Panbeh: open the app and choose the chat.") }
        } catch {
            say("این مورد را نشد به پنبه داد.", "This couldn't be given to Panbeh.")
        }
    }

    private enum Content { case text(String), file(URL) }

    private func read(_ p: NSItemProvider, into dir: URL) async -> Content? {
        let types = p.registeredTypeIdentifiers.compactMap { UTType($0) }
        // the picture or video of a live photo, not its bundle
        let media = types.first { $0.conforms(to: .movie) } ?? types.first { $0.conforms(to: .image) }
        if media == nil, let t = types.first(where: { $0.conforms(to: .url) || $0.conforms(to: .plainText) }) {
            switch try? await p.loadItem(forTypeIdentifier: t.identifier) {
            case let u as URL: return u.isFileURL ? copy(u, into: dir) : .text(u.absoluteString)
            case let s as String: return .text(s)
            case let d as Data where p.suggestedName == nil:
                if let u = t.conforms(to: .url) ? URL(dataRepresentation: d, relativeTo: nil) : nil { return u.isFileURL ? copy(u, into: dir) : .text(u.absoluteString) }
                return String(data: d, encoding: .utf8).map { .text($0) }
            default: break
            }
        }
        guard let t = media ?? types.first(where: { $0.conforms(to: .data) }) else { return nil }
        let file: Content? = await withCheckedContinuation { done in
            // the file is only there inside this closure
            p.loadFileRepresentation(forTypeIdentifier: t.identifier) { url, _ in done.resume(returning: url.flatMap { self.copy($0, into: dir, move: true) }) }
        }
        if let file { return file }
        // an app that hands over the picture itself
        let raw = try? await p.loadItem(forTypeIdentifier: t.identifier)
        if let u = raw as? URL, u.isFileURL { return copy(u, into: dir) }
        guard let d = (raw as? UIImage)?.pngData() ?? raw as? Data else { return nil }
        let ext = raw is UIImage ? "png" : t.preferredFilenameExtension ?? "bin"
        let url = dir.appendingPathComponent("\((p.suggestedName as NSString?)?.lastPathComponent ?? "file").\(ext)")
        return (try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)) != nil && (try? d.write(to: url)) != nil ? .file(url) : nil
    }

    private nonisolated func copy(_ from: URL, into dir: URL, move: Bool = false) -> Content? {
        let fm = FileManager.default, to = dir.appendingPathComponent(from.lastPathComponent)
        let scoped = from.startAccessingSecurityScopedResource()
        defer { if scoped { from.stopAccessingSecurityScopedResource() } }
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        if move, (try? fm.moveItem(at: from, to: to)) != nil { return .file(to) }
        return (try? fm.copyItem(at: from, to: to)) != nil ? .file(to) : nil
    }

    /// An extension can't open an app by itself; the share sheet's own application object, up the responder chain, can.
    private func openApp() async -> Bool {
        guard let url = URL(string: Inbox.link + ":") else { return false }
        var r: UIResponder? = self
        while let x = r {
            if let a = x as? UIApplication { return await a.open(url, options: [:]) }
            r = x.next
        }
        return false
    }

    private func finish() { extensionContext?.completeRequest(returningItems: nil) }

    private func say(_ fa: String, _ en: String) {
        let persian = Locale.preferredLanguages.first?.hasPrefix("fa") == true
        let a = UIAlertController(title: nil, message: persian ? fa : en, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: persian ? "باشد" : "OK", style: .default) { _ in self.finish() })
        present(a, animated: true)
    }
}
