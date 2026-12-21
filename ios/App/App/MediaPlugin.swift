import AVFoundation
import Capacitor
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers
import WebKit

/// The in-app gallery behind the media sheet (src/gallery.ts): lists the photo library. MediaHandler serves the
/// pictures. Android's twin is MediaPlugin.java.
@objc(MediaPlugin)
public class MediaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MediaPlugin"
    public let jsName = "Media"
    public let pluginMethods: [CAPPluginMethod] = ["status", "request", "albums", "list", "openSettings", "pickMore"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let queue = DispatchQueue(label: "ir.panbeh.media", qos: .userInitiated)
    /// The list being paged through (on `queue`); a first page reads the library anew.
    private var paged: (album: String?, assets: PHFetchResult<PHAsset>)?

    private func state() -> [String: Any] {
        let s: String
        switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
        case .authorized: s = "granted"
        case .limited: s = "partial"
        case .notDetermined: s = "unasked"
        default: s = "blocked" // iOS asks once; after that it's in Settings
        }
        return ["state": s]
    }

    @objc func status(_ call: CAPPluginCall) { call.resolve(state()) }

    @objc func request(_ call: CAPPluginCall) {
        PHPhotoLibrary.requestAuthorization(for: .readWrite) { _ in call.resolve(self.state()) }
    }

    @objc func pickMore(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .limited, let vc = self.bridge?.viewController else { return call.resolve(self.state()) }
            PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: vc) { _ in call.resolve(self.state()) }
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }
        call.resolve()
    }

    private static func options() -> PHFetchOptions {
        let o = PHFetchOptions()
        o.predicate = NSPredicate(format: "mediaType IN %@", [PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue])
        o.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        return o
    }

    @objc func albums(_ call: CAPPluginCall) {
        queue.async {
            var found: [PHAssetCollection] = []
            for t in [PHAssetCollectionSubtype.smartAlbumFavorites, .smartAlbumVideos, .smartAlbumScreenshots] {
                PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: t, options: nil).enumerateObjects { c, _, _ in found.append(c) }
            }
            PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil).enumerateObjects { c, _, _ in found.append(c) }
            let out: [[String: Any]] = found.compactMap { c in
                let a = PHAsset.fetchAssets(in: c, options: Self.options())
                guard let cover = a.firstObject else { return nil }
                return ["id": c.localIdentifier, "name": c.localizedTitle ?? "", "count": a.count, "cover": MediaID.encode(cover)]
            }
            call.resolve(["albums": out])
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        let album = call.getString("album"), after = call.getString("beforeId"), limit = max(1, min(call.getInt("limit") ?? 60, 500))
        queue.async {
            if after == nil || self.paged?.album != album || self.paged == nil {
                if let album {
                    guard let c = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [album], options: nil).firstObject else { return call.resolve(["items": []]) }
                    self.paged = (album, PHAsset.fetchAssets(in: c, options: Self.options()))
                } else { self.paged = (nil, PHAsset.fetchAssets(with: Self.options())) }
            }
            let assets = self.paged!.assets
            var from = 0
            if let after {
                let i = MediaID.asset(after).map { assets.index(of: $0) } ?? NSNotFound
                guard i != NSNotFound else { return call.resolve(["items": []]) } // deleted meanwhile: the next opening starts over
                from = i + 1
            }
            guard from < assets.count else { return call.resolve(["items": []]) }
            let items: [[String: Any]] = assets.objects(at: IndexSet(from..<min(from + limit, assets.count))).map { a in
                let k = MediaKind(a)
                var o: [String: Any] = ["id": MediaID.encode(a), "kind": a.mediaType == .video ? "video" : "image", "mime": k.mime, "name": k.name,
                                        "date": Int(a.creationDate?.timeIntervalSince1970 ?? 0), "w": a.pixelWidth, "h": a.pixelHeight]
                if a.mediaType == .video { o["duration"] = Int(a.duration * 1000) }
                return o
            }
            call.resolve(["items": items])
        }
    }
}

/// A photo's identifier has slashes, and ours is one piece of a path.
enum MediaID {
    static func encode(_ a: PHAsset) -> String { a.localIdentifier.replacingOccurrences(of: "/", with: "~") }
    static func asset(_ s: String) -> PHAsset? {
        PHAsset.fetchAssets(withLocalIdentifiers: [s.replacingOccurrences(of: "~", with: "/")], options: nil).firstObject
    }
}

/// What a photo or video is handed to the page as: PNG and GIF stay, any other picture is a JPEG and any video an MP4,
/// since other clients don't show HEIC and many don't play HEVC.
struct MediaKind {
    let type: UTType, name: String
    var mime: String { type.preferredMIMEType ?? "application/octet-stream" }

    init(_ a: PHAsset) {
        let r = PHAssetResource.assetResources(for: a).first
        let own = r.flatMap { UTType($0.uniformTypeIdentifier) }
        if a.mediaType == .video { type = .mpeg4Movie } else if own == .png || own == .gif { type = own! } else { type = .jpeg }
        let base = ((r?.originalFilename ?? "photo") as NSString).deletingPathExtension
        name = base + "." + (type == .jpeg ? "jpg" : type.preferredFilenameExtension ?? "bin")
    }
}

/// Serves /_media/thumb/<id>?s=<px> and /_media/file/<id> on the app's own origin, so an <img> or a fetch just works;
/// everything else is Capacitor's. Only what the user allowed resolves, the rest is a 404.
final class MediaHandler: NSObject, WKURLSchemeHandler {
    private let inner: WKURLSchemeHandler
    /// Requests still wanted (main thread): answering one WebKit has stopped is an exception.
    private var live: [ObjectIdentifier: () -> Void] = [:]
    private let queue = DispatchQueue(label: "ir.panbeh.media.serve", qos: .userInitiated, attributes: .concurrent)
    init(inner: WKURLSchemeHandler) { self.inner = inner }

    func webView(_ w: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.path.hasPrefix("/_media/") else { return inner.webView(w, start: task) }
        let key = ObjectIdentifier(task)
        live[key] = {}
        let seg = url.path.split(separator: "/")
        guard seg.count == 3, seg[1] == "thumb" || seg[1] == "file" else { return fail(task, 404) }
        queue.async {
            guard let a = MediaID.asset(String(seg[2])) else { return self.fail(task, 404) }
            if seg[1] == "thumb" {
                let s = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "s" }?.value.flatMap { Double($0) } ?? 256
                self.thumb(a, CGFloat(max(64, min(s, 512))), task)
            } else if a.mediaType == .video { self.video(a, task) } else { self.photo(a, task) }
        }
    }

    func webView(_ w: WKWebView, stop task: WKURLSchemeTask) {
        guard task.request.url?.path.hasPrefix("/_media/") == true else { return inner.webView(w, stop: task) }
        live.removeValue(forKey: ObjectIdentifier(task))?()
    }

    /// What stops the work if the page no longer wants it.
    private func onStop(_ task: WKURLSchemeTask, _ f: @escaping () -> Void) {
        DispatchQueue.main.async {
            if self.live[ObjectIdentifier(task)] != nil { self.live[ObjectIdentifier(task)] = f } else { f() }
        }
    }

    private func answer(_ task: WKURLSchemeTask, _ code: Int, _ headers: [String: String], _ data: Data) {
        DispatchQueue.main.async {
            guard self.live.removeValue(forKey: ObjectIdentifier(task)) != nil, let url = task.request.url else { return }
            task.didReceive(HTTPURLResponse(url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: headers.merging(["Content-Length": String(data.count)]) { $1 })!)
            task.didReceive(data)
            task.didFinish()
        }
    }
    private func fail(_ task: WKURLSchemeTask, _ code: Int) { answer(task, code, ["Content-Type": "text/plain", "Cache-Control": "no-store"], Data()) }

    private func thumb(_ a: PHAsset, _ px: CGFloat, _ task: WKURLSchemeTask) {
        let o = PHImageRequestOptions()
        o.deliveryMode = .highQualityFormat
        o.resizeMode = .fast
        o.isNetworkAccessAllowed = true
        let id = PHImageManager.default().requestImage(for: a, targetSize: CGSize(width: px, height: px), contentMode: .aspectFit, options: o) { image, _ in
            self.queue.async {
                guard let d = image?.jpegData(compressionQuality: 0.85) else { return self.fail(task, 404) }
                self.answer(task, 200, ["Content-Type": "image/jpeg", "Cache-Control": "max-age=86400"], d)
            }
        }
        onStop(task) { PHImageManager.default().cancelImageRequest(id) }
    }

    private func photo(_ a: PHAsset, _ task: WKURLSchemeTask) {
        let o = PHImageRequestOptions()
        o.isNetworkAccessAllowed = true
        o.deliveryMode = .highQualityFormat
        let want = MediaKind(a)
        let id = PHImageManager.default().requestImageDataAndOrientation(for: a, options: o) { data, uti, _, _ in
            self.queue.async {
                guard let data else { return self.fail(task, 404) }
                guard let out = uti == want.type.identifier ? data : Self.convert(data, to: want.type) else { return self.fail(task, 500) }
                self.answer(task, 200, ["Content-Type": want.mime, "Cache-Control": "no-store"], out)
            }
        }
        onStop(task) { PHImageManager.default().cancelImageRequest(id) }
    }

    /// The same picture as another type, with its orientation and other properties.
    static func convert(_ data: Data, to type: UTType) -> Data? {
        let out = NSMutableData()
        guard let from = CGImageSourceCreateWithData(data as CFData, nil),
              let to = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImageFromSource(to, from, CGImageSourceGetPrimaryImageIndex(from), [kCGImageDestinationLossyCompressionQuality: 0.92] as CFDictionary)
        return CGImageDestinationFinalize(to) ? out as Data : nil
    }

    private func video(_ a: PHAsset, _ task: WKURLSchemeTask) {
        let o = PHVideoRequestOptions()
        o.isNetworkAccessAllowed = true
        o.deliveryMode = .highQualityFormat
        let id = PHImageManager.default().requestExportSession(forVideo: a, options: o, exportPreset: AVAssetExportPreset1920x1080) { s, _ in
            guard let s, let to = try? Files.fresh("video.mp4") else { return self.fail(task, 404) }
            s.outputURL = to
            s.outputFileType = .mp4
            s.shouldOptimizeForNetworkUse = true
            self.onStop(task) { s.cancelExport() }
            s.exportAsynchronously {
                defer { try? FileManager.default.removeItem(at: to.deletingLastPathComponent()) }
                guard s.status == .completed, let d = try? Data(contentsOf: to, options: .mappedIfSafe) else { return self.fail(task, 500) }
                self.answer(task, 200, ["Content-Type": "video/mp4", "Cache-Control": "no-store"], d)
            }
        }
        onStop(task) { PHImageManager.default().cancelImageRequest(id) }
    }
}
