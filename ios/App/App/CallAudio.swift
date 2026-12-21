import AVFoundation
import UIKit

/// A call's sound: keeps it going in the background and picks where it plays. WebKit plays and records; this only sets up
/// the app's audio session around it.
final class CallAudio {
    /// Where the sound can go, or it moved.
    var onRoutes: (() -> Void)?
    /// A phone call or an alarm took the sound (true), or gave it back.
    var onHold: ((Bool) -> Void)?
    private(set) var on = false
    private var video = false
    private let session = AVAudioSession.sharedInstance()
    private var tokens: [NSObjectProtocol] = []
    private static let speaker = 1, earpiece = 2 // headsets: their port's hash

    func set(on: Bool, video: Bool) {
        let starting = on && !self.on, ending = !on && self.on
        let camera = on && !starting && video && !self.video
        self.on = on
        self.video = video
        if starting || camera {
            try? session.setCategory(.playAndRecord, mode: video ? .videoChat : .voiceChat, options: [.allowBluetoothHFP, .allowBluetoothA2DP])
            try? session.setActive(true)
        }
        if starting {
            if video, !headset(session.currentRoute) { try? session.overrideOutputAudioPort(.speaker) }
            watch()
        }
        if ending {
            tokens.forEach(NotificationCenter.default.removeObserver)
            tokens = []
            try? session.overrideOutputAudioPort(.none)
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(.ambient)
        }
        update()
    }

    private func watch() {
        let nc = NotificationCenter.default
        tokens = [
            nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
                self?.update()
                self?.onRoutes?()
            },
            nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
                guard let self, let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, let t = AVAudioSession.InterruptionType(rawValue: raw) else { return }
                if t == .ended { try? self.session.setActive(true) }
                self.onHold?(t == .began)
            },
        ]
    }

    /// Voice at the ear: the screen goes dark. Video: it stays on.
    private func update() {
        let ear = session.currentRoute.outputs.first?.portType == .builtInReceiver
        DispatchQueue.main.async { [on, video] in
            UIDevice.current.isProximityMonitoringEnabled = on && !video && ear
            UIApplication.shared.isIdleTimerDisabled = on && video
        }
    }

    private func kind(_ p: AVAudioSession.Port) -> String? {
        switch p {
        case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE, .carAudio: return "bluetooth"
        case .headsetMic, .headphones, .usbAudio: return "wired"
        default: return nil
        }
    }
    private func headset(_ r: AVAudioSessionRouteDescription) -> Bool { r.outputs.contains { kind($0.portType) != nil } }
    private func id(_ p: AVAudioSessionPortDescription) -> Int { 100 + abs(p.portName.hashValue % 1_000_000) }

    func routes() -> [String: Any] {
        var list: [[String: Any]] = []
        let out = session.currentRoute.outputs.first
        // an iPad has no earpiece
        if UIDevice.current.userInterfaceIdiom == .phone { list.append(["id": Self.earpiece, "kind": "earpiece", "name": ""]) }
        list.append(["id": Self.speaker, "kind": "speaker", "name": ""])
        var ports = session.availableInputs ?? []
        if let out { ports.append(out) } // headphones without a microphone are no input
        for p in ports {
            guard let k = kind(p.portType), !list.contains(where: { $0["id"] as? Int == id(p) }) else { continue }
            list.append(["id": id(p), "kind": k, "name": p.portName])
        }
        let now = out.map { $0.portType == .builtInSpeaker ? Self.speaker : $0.portType == .builtInReceiver ? Self.earpiece : id($0) } ?? -1
        return ["routes": list, "current": now]
    }

    func route(_ to: Int) {
        if to == Self.speaker { try? session.overrideOutputAudioPort(.speaker) } else {
            try? session.overrideOutputAudioPort(.none)
            let ports = session.availableInputs ?? []
            try? session.setPreferredInput(to == Self.earpiece ? ports.first { $0.portType == .builtInMic } : ports.first { id($0) == to })
        }
        update()
    }

    func speaker(_ on: Bool) { route(on ? Self.speaker : Self.earpiece) }
}
