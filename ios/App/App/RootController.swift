import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit
import Capacitor

/// Holds the page and makes room for the keyboard under it. The page's height follows the keyboard (WebKit alone would
/// scroll the whole page up instead), and the page is told how the keyboard moves, so a chat rides it (src/ui/imeSlide.ts).
/// The same contract as Android's MainActivity.holdPageForKeyboard.
final class RootController: UIViewController {
    let page = PageController()
    private var bottom: NSLayoutConstraint!
    private var tint: NSKeyValueObservation?
    /// How much of us the keyboard covers, or will once it has arrived.
    private var overlap: CGFloat = 0
    /// The keyboard is on its way up and the page keeps its height until it has arrived.
    private var holding = false

    override var childForStatusBarStyle: UIViewController? { page }
    override var childForStatusBarHidden: UIViewController? { page }
    override var childForHomeIndicatorAutoHidden: UIViewController? { page }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        addChild(page)
        page.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(page.view)
        bottom = page.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        NSLayoutConstraint.activate([
            page.view.topAnchor.constraint(equalTo: view.topAnchor), bottom,
            page.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            page.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        page.didMove(toParent: self)
        // the page's own color shows behind the keyboard's rounded corners, and where the page has grown but isn't painted yet
        tint = page.webView?.observe(\.underPageBackgroundColor, options: [.initial, .new]) { [weak self] w, _ in
            self?.view.backgroundColor = w.underPageBackgroundColor
            w.backgroundColor = w.underPageBackgroundColor
            w.scrollView.backgroundColor = w.underPageBackgroundColor
        }
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(keyboardMoves), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        nc.addObserver(self, selector: #selector(keyboardArrived), name: UIResponder.keyboardDidShowNotification, object: nil)
    }

    /// An iPad's window has its close and resize buttons in the top corner, outside the safe area: the page's headers,
    /// which all start at the safe area, go under them.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard #available(iOS 26.0, *), traitCollection.userInterfaceIdiom == .pad else { return }
        let top = max(0, view.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top - view.safeAreaInsets.top)
        if page.additionalSafeAreaInsets.top != top { page.additionalSafeAreaInsets.top = top }
    }

    @objc private func keyboardMoves(_ n: Notification) {
        guard let end = n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect, let screen = view.window?.screen else { return }
        let f = view.convert(end, from: screen.coordinateSpace)
        // an iPad's floating or split keyboard doesn't reach the bottom: it covers, nothing makes room
        let docked = f.maxY >= view.bounds.maxY - 1
        let now = docked ? max(0, view.bounds.intersection(f).height) : 0
        guard now != overlap else { return }
        let rising = overlap == 0
        overlap = now
        let seconds = n.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        let move: [String: Any] = [
            "by": now * screen.scale, "ms": seconds * 1000, "at": Date().timeIntervalSince1970 * 1000,
            "easing": "cubic-bezier(0.38, 0.7, 0.125, 1)", // UIKit's keyboard curve
        ]
        if now == 0 { // going down: the page grows now, its slide starts with it
            holding = false
            page.panbeh.notifyListeners("ime", data: move)
            fit()
        } else if rising, page.panbeh.holdIme {
            holding = true // the emoji panel stands there meanwhile
        } else if rising, page.panbeh.slideIme, page.panbeh.hasListeners("ime"), seconds > 0 {
            holding = true
            page.panbeh.notifyListeners("ime", data: move)
        } else if !holding {
            fit()
        }
    }

    @objc private func keyboardArrived() {
        guard holding else { return }
        holding = false
        fit()
    }

    private func fit() {
        bottom.constant = -overlap
        view.layoutIfNeeded()
    }
}

/// No bar with arrows and "Done" above the keyboard: the composer sits there. And no Look Up, Translate or web search on
/// selected text: they send a message's words to Apple or a search engine.
private final class PanbehWebView: WKWebView {
    override var inputAccessoryView: UIView? { nil }
    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        builder.remove(menu: .lookup)
        guard formats, #available(iOS 16.0, *) else { return }
        let format = UIAction(title: tr("format"), image: UIImage(systemName: "textformat")) { [weak self] _ in self?.evaluateJavaScript("window.panbehFormat?.()") }
        builder.insertSibling(UIMenu(options: .displayInline, children: [format]), afterMenu: .standardEdit)
    }
    /// Text is selected in the message box: the system's menu gets "Formatting", which opens the page's own (Composer.tsx).
    var formats = false { didSet { if formats != oldValue { UIMenuSystem.context.setNeedsRebuild() } } }
}

/// Back: a swipe in from the edge the page's back arrow is on. The page's edge, not the screen's as with
/// UIScreenEdgePanGestureRecognizer: on an iPad the app can be a window in the middle. It only watches the finger and never
/// says it has begun, since WebKit could then put it off or stop it. A slow swipe there can still resize the window instead:
/// iPadOS takes that one.
private final class EdgeSwipe: UIGestureRecognizer {
    var side: CGFloat = -1 // 1: from the left edge, -1: from the right one
    var back: () -> Void = {}
    private var from: CGPoint?
    private var last: [(x: CGFloat, t: TimeInterval)] = []

    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let view, let p = touches.first?.location(in: view), event.touches(for: self)?.count == 1,
              (side > 0 ? p.x : view.bounds.width - p.x) <= 20 else { return state = .failed } // 20: as in onBackSwipe (src/native.ts)
        from = p
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = touches.first else { return }
        last = last.filter { t.timestamp - $0.t < 0.1 } + [(t.location(in: view).x, t.timestamp)]
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        defer { state = .failed }
        guard let from, let t = touches.first else { return }
        let p = t.location(in: view), moved = (p.x - from.x) * side
        let speed = last.first.map { t.timestamp > $0.t ? (p.x - $0.x) * side / (t.timestamp - $0.t) : 0 } ?? 0
        guard moved > abs(p.y - from.y) else { return } // up or down is a scroll
        if speed > -50, moved > 80 || (moved > 20 && speed > 400) { back() }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }

    override func reset() {
        from = nil
        last = []
    }
}

/// The page: Capacitor's web view with our plugins, the phone's gallery served on the app's origin, and back from the edge.
final class PageController: CAPBridgeViewController {
    let panbeh = PanbehPlugin()
    var formats = false { didSet { (webView as? PanbehWebView)?.formats = formats } }
    private var instance: InstanceConfiguration?
    private var pin: NSKeyValueObservation?
    private let edge = EdgeSwipe()

    override func webViewConfiguration(for c: InstanceConfiguration) -> WKWebViewConfiguration {
        instance = c
        let w = super.webViewConfiguration(for: c)
        w.allowsPictureInPictureMediaPlayback = true
        if #available(iOS 18.0, *) { w.writingToolsBehavior = .none } // Apple Intelligence can send the text to Apple's servers
        return w
    }

    /// Capacitor registers its handler for the app's scheme, and one can't be replaced: a second configuration, equal to
    /// the first, takes ours, which answers /_media/... and passes everything else on.
    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        guard let instance, let scheme = instance.localURL.scheme, let inner = configuration.urlSchemeHandler(forURLScheme: scheme) else {
            return PanbehWebView(frame: frame, configuration: configuration)
        }
        let c = webViewConfiguration(for: instance)
        c.userContentController = configuration.userContentController
        c.setURLSchemeHandler(MediaHandler(inner: inner), forURLScheme: scheme)
        return PanbehWebView(frame: frame, configuration: c)
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(panbeh)
        bridge?.registerPluginInstance(MediaPlugin())
        guard let webView else { return }
        #if DEBUG
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        #endif
        // RootController makes room for the keyboard: WebKit's own inset and scroll would move the page a second time
        for n in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillHideNotification,
                  UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidChangeFrameNotification] {
            NotificationCenter.default.removeObserver(webView, name: n, object: nil)
        }
        pin = webView.scrollView.observe(\.contentOffset) { s, _ in
            if s.contentOffset != .zero { s.contentOffset = .zero } // the page never scrolls itself, only what's in it
        }
        edge.cancelsTouchesInView = false
        edge.delaysTouchesEnded = false
        edge.back = { [weak self] in self?.panbeh.notifyListeners("back", data: nil) }
        webView.addGestureRecognizer(edge)
        updateEdge()
    }

    func updateEdge() { edge.side = Prefs.lang == "en" ? 1 : -1 }
}
