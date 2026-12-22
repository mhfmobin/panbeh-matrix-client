import UIKit
import Capacitor
import Photos
import PhotosUI
import QuickLook
import UniformTypeIdentifiers

/// Files between the page and the phone: saving, sharing, opening, and picking photos. The page reads what's picked
/// through Capacitor's file bridge, so a file:// address is all it gets.
final class Files: NSObject {
    /// Emptied at every start.
    static let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("panbeh", isDirectory: true)
    /// "On My iPhone › Panbeh" in the Files app.
    static let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]

    enum Place { case files, folder, share }
    /// A file being written: opened by saveOpen or shareOpen, filled by saveChunk, ended by saveClose, shareClose or saveAbort.
    final class Save {
        let url: URL, place: Place, handle: FileHandle
        /// The folder picked in "Save as", ours to write in until it's let go.
        let folder: URL?
        init(url: URL, place: Place, folder: URL? = nil) throws {
            guard FileManager.default.createFile(atPath: url.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
            (self.url, self.place, self.folder) = (url, place, folder)
            handle = try FileHandle(forWritingTo: url)
        }
        func drop() {
            try? handle.close()
            try? FileManager.default.removeItem(at: url)
            folder?.stopAccessingSecurityScopedResource()
        }
    }

    private var saves: [String: Save] = [:]
    private let lock = NSLock()
    /// What the open picker or viewer answers to.
    fileprivate var folderPicked: ((URL?) -> Void)?
    fileprivate var photosPicked: (([PHPickerResult]) -> Void)?
    fileprivate var photoTaken: ((UIImage?) -> Void)?
    fileprivate var viewing: URL?
    fileprivate var viewingFolder: URL?

    func add(_ s: Save) -> String {
        let id = UUID().uuidString
        lock.withLock { saves[id] = s }
        return id
    }
    func get(_ id: String) -> Save? { lock.withLock { saves[id] } }
    func take(_ id: String) -> Save? { lock.withLock { saves.removeValue(forKey: id) } }

    /// A sender's file name with nothing in it that leaves its folder. The page cleans it too.
    static func clean(_ name: String) -> String {
        let s = name.components(separatedBy: CharacterSet(charactersIn: "/\\:").union(.controlCharacters)).joined(separator: "_")
            .drop { $0 == "." || $0.isWhitespace }
        return s.isEmpty ? "file" : String(s.suffix(200))
    }

    /// name.ext, or name 2.ext and so on if it's taken.
    static func free(_ name: String, in dir: URL) -> URL {
        let n = name as NSString
        var url = dir.appendingPathComponent(name), k = 2
        while FileManager.default.fileExists(atPath: url.path) {
            let base = "\(n.deletingPathExtension) \(k)"
            url = dir.appendingPathComponent(n.pathExtension.isEmpty ? base : "\(base).\(n.pathExtension)")
            k += 1
        }
        return url
    }

    /// A new folder in the scratch space, so files of the same name don't meet.
    static func fresh(_ name: String) throws -> URL {
        let dir = scratch.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent(clean(name))
    }

    static func entry(_ url: URL, type: String? = nil) -> [String: Any] {
        ["uri": url.absoluteString, "name": url.lastPathComponent, "type": type ?? UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? ""]
    }
}

extension Files: UIDocumentPickerDelegate, PHPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate,
    QLPreviewControllerDataSource, QLPreviewControllerDelegate {
    func pickFolder(from vc: UIViewController, _ done: @escaping (URL?) -> Void) {
        folderPicked = done
        let p = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        p.delegate = self
        vc.present(p, animated: true)
    }
    func documentPicker(_ c: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { folderPicked?(urls.first); folderPicked = nil }
    func documentPickerWasCancelled(_ c: UIDocumentPickerViewController) { folderPicked?(nil); folderPicked = nil }

    func pickPhotos(from vc: UIViewController, multiple: Bool, _ done: @escaping ([PHPickerResult]) -> Void) {
        photosPicked = done
        var c = PHPickerConfiguration()
        c.selectionLimit = multiple ? 0 : 1
        c.selection = .ordered
        c.filter = .any(of: [.images, .videos])
        c.preferredAssetRepresentationMode = .compatible // JPEG and H.264, which every other client shows
        let p = PHPickerViewController(configuration: c)
        p.delegate = self
        p.presentationController?.delegate = self
        vc.present(p, animated: true)
    }
    func picker(_ p: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        p.dismiss(animated: true)
        photosPicked?(results)
        photosPicked = nil
    }

    func takePhoto(from vc: UIViewController, _ done: @escaping (UIImage?) -> Void) {
        photoTaken = done
        let p = UIImagePickerController()
        p.sourceType = .camera
        p.delegate = self
        vc.present(p, animated: true)
    }
    func imagePickerController(_ p: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        p.dismiss(animated: true)
        photoTaken?(info[.originalImage] as? UIImage)
        photoTaken = nil
    }
    func imagePickerControllerDidCancel(_ p: UIImagePickerController) {
        p.dismiss(animated: true)
        photoTaken?(nil)
        photoTaken = nil
    }

    func view(_ url: URL, folder: URL?, from vc: UIViewController) {
        (viewing, viewingFolder) = (url, folder)
        let q = QLPreviewController()
        q.dataSource = self
        q.delegate = self
        vc.present(q, animated: true)
    }
    func numberOfPreviewItems(in c: QLPreviewController) -> Int { viewing == nil ? 0 : 1 }
    func previewController(_ c: QLPreviewController, previewItemAt i: Int) -> QLPreviewItem { viewing! as NSURL }
    func previewControllerDidDismiss(_ c: QLPreviewController) {
        viewingFolder?.stopAccessingSecurityScopedResource()
        (viewing, viewingFolder) = (nil, nil)
    }
}

extension Files: UIAdaptivePresentationControllerDelegate {
    /// The photo picker swiped away: that's no choice either, and the picker itself doesn't say.
    func presentationControllerDidDismiss(_ p: UIPresentationController) { photosPicked?([]); photosPicked = nil }
}

extension PanbehPlugin {
    private var top: UIViewController? {
        var vc = bridge?.viewController
        while let p = vc?.presentedViewController, !p.isBeingDismissed { vc = p }
        return vc
    }

    /// Opens a downloaded file for writing: a folder picked by the user when `ask`; else the app's folder in Files.
    /// Not Photos: iCloud Photos would upload it. The share sheet can still put it there.
    /// Resolves { id, picked }, or { id: null } when the picker was closed.
    @objc func saveOpen(_ call: CAPPluginCall) {
        let name = Files.clean(call.getString("name", "file"))
        func open(_ make: () throws -> Files.Save) {
            do {
                let s = try make()
                call.resolve(["id": files.add(s), "picked": s.place == .folder])
            } catch { call.reject(error.localizedDescription) }
        }
        if call.getBool("ask", false) {
            DispatchQueue.main.async {
                guard let vc = self.top else { return call.reject("no window") }
                self.files.pickFolder(from: vc) { dir in
                    guard let dir else { return call.resolve(["id": NSNull()]) }
                    guard dir.startAccessingSecurityScopedResource() else { return call.reject("can't open the folder") }
                    open {
                        do { return try Files.Save(url: Files.free(name, in: dir), place: .folder, folder: dir) } catch {
                            dir.stopAccessingSecurityScopedResource()
                            throw error
                        }
                    }
                }
            }
        } else {
            open { try Files.Save(url: Files.free(name, in: Files.documents), place: .files) }
        }
    }

    @objc func saveChunk(_ call: CAPPluginCall) {
        let id = call.getString("id", "")
        guard let s = files.get(id), let d = call.getString("data").flatMap({ Data(base64Encoded: $0) }) else { return call.reject("no such file") }
        do {
            try s.handle.write(contentsOf: d)
            call.resolve()
        } catch {
            files.take(id)?.drop()
            call.reject(error.localizedDescription)
        }
    }

    /// Resolves { uri? }: it opens the copy again later (openFile).
    @objc func saveClose(_ call: CAPPluginCall) {
        guard let s = files.take(call.getString("id", "")) else { return call.reject("no such file") }
        do { try s.handle.close() } catch {
            s.drop()
            return call.reject(error.localizedDescription)
        }
        switch s.place {
        case .files, .share:
            // the app's folder moves with every update: only the name lasts
            Backup.exclude(s.url)
            call.resolve(["uri": "documents:" + s.url.lastPathComponent])
        case .folder:
            let mark = try? s.url.bookmarkData()
            s.folder?.stopAccessingSecurityScopedResource()
            call.resolve(mark.map { ["uri": "bookmark:" + $0.base64EncodedString()] } ?? [:])
        }
    }

    @objc func saveAbort(_ call: CAPPluginCall) {
        files.take(call.getString("id", ""))?.drop()
        call.resolve()
    }

    @objc func shareOpen(_ call: CAPPluginCall) {
        do { call.resolve(["id": files.add(try Files.Save(url: Files.fresh(call.getString("name", "file")), place: .share))]) } catch { call.reject(error.localizedDescription) }
    }

    @objc func shareClose(_ call: CAPPluginCall) {
        guard let s = files.take(call.getString("id", "")) else { return call.reject("no such file") }
        do { try s.handle.close() } catch {
            s.drop()
            return call.reject(error.localizedDescription)
        }
        DispatchQueue.main.async {
            guard let vc = self.top else { return call.reject("no window") }
            self.share(s.url, from: vc)
            call.resolve()
        }
    }

    private func share(_ url: URL, from vc: UIViewController) {
        let a = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let p = a.popoverPresentationController { // an iPad shows it as a popover, which needs a place
            p.sourceView = vc.view
            p.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
            p.permittedArrowDirections = []
        }
        vc.present(a, animated: true)
    }

    /// Opens a saved copy. Rejects with "gone" if it isn't there any more; the page then downloads it again.
    @objc func openFile(_ call: CAPPluginCall) {
        let uri = call.getString("uri", "")
        var url: URL?, folder: URL?
        if uri.hasPrefix("documents:") {
            url = Files.documents.appendingPathComponent(Files.clean(String(uri.dropFirst(10))))
        } else if uri.hasPrefix("bookmark:"), let d = Data(base64Encoded: String(uri.dropFirst(9))) {
            var stale = false
            url = try? URL(resolvingBookmarkData: d, bookmarkDataIsStale: &stale)
            if let u = url, u.startAccessingSecurityScopedResource() { folder = u }
        }
        guard let url, FileManager.default.isReadableFile(atPath: url.path) else {
            folder?.stopAccessingSecurityScopedResource()
            return call.reject("gone")
        }
        DispatchQueue.main.async {
            guard let vc = self.top else { return call.reject("no window") }
            if QLPreviewController.canPreview(url as NSURL) { self.files.view(url, folder: folder, from: vc) } else { self.share(url, from: vc) }
            call.resolve()
        }
    }

    // ---------- photos ----------

    @objc func pickImages(_ call: CAPPluginCall) {
        let multiple = call.getBool("multiple", true)
        DispatchQueue.main.async {
            guard let vc = self.top else { return call.reject("no picker") }
            self.files.pickPhotos(from: vc, multiple: multiple) { results in
                var out = [[String: Any]?](repeating: nil, count: results.count)
                let group = DispatchGroup(), lock = NSLock()
                for (i, r) in results.enumerated() {
                    let p = r.itemProvider
                    let types = p.registeredTypeIdentifiers.compactMap { UTType($0) }
                    let pick = types.first { $0.conforms(to: .movie) } ?? [UTType.gif, .png, .jpeg].first { types.contains($0) } ?? types.first { $0.conforms(to: .image) }
                    guard let pick else { continue }
                    group.enter()
                    p.loadFileRepresentation(forTypeIdentifier: pick.identifier) { url, _ in
                        defer { group.leave() }
                        // theirs goes when this returns
                        guard let url, let to = try? Files.fresh(url.lastPathComponent), (try? FileManager.default.copyItem(at: url, to: to)) != nil else { return }
                        lock.withLock { out[i] = Files.entry(to) }
                    }
                }
                group.notify(queue: .main) { call.resolve(["files": out.compactMap { $0 }]) }
            }
        }
    }

    @objc func pickCamera(_ call: CAPPluginCall) {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return call.reject("no camera") }
        AVCaptureDevice.requestAccess(for: .video) { ok in
            guard ok else { return call.reject("no camera") }
            DispatchQueue.main.async {
                guard let vc = self.top else { return call.reject("no camera") }
                self.files.takePhoto(from: vc) { image in
                    guard let image else { return call.resolve(["files": []]) }
                    DispatchQueue.global(qos: .userInitiated).async {
                        guard let d = image.jpegData(compressionQuality: 0.92), let to = try? Files.fresh("camera.jpg"), (try? d.write(to: to)) != nil else { return call.reject("no camera") }
                        call.resolve(["files": [Files.entry(to)]])
                    }
                }
            }
        }
    }

    /// An image on the clipboard. Asked only after a paste that brought the page none; looking at the types first keeps
    /// iOS from asking about a paste of text.
    @objc func clipboardImage(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let b = UIPasteboard.general
            guard b.hasImages else { return call.resolve(["files": []]) }
            var out: [[String: Any]] = []
            for t in [UTType.gif, .png, .jpeg] {
                guard let d = b.data(forPasteboardType: t.identifier), let to = try? Files.fresh("clipboard." + t.preferredFilenameExtension!), (try? d.write(to: to)) != nil else { continue }
                out = [Files.entry(to)]
                break
            }
            if out.isEmpty, let d = b.image?.pngData(), let to = try? Files.fresh("clipboard.png"), (try? d.write(to: to)) != nil { out = [Files.entry(to)] }
            call.resolve(["files": out])
        }
    }
}
