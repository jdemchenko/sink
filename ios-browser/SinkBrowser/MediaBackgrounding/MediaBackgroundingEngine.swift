import Foundation
import UIKit
import WebKit

/// Prevents WKUserContentController from strongly retaining Swift script message handlers.
final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var delegate: WKScriptMessageHandler?

    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

/// Manages Brave-class all-frames media backgrounding (`forMainFrameOnly: false`, `.page` world)
/// and PR #40830-style background/foreground transition resume guards across all active WKWebViews.
///
/// Important: never calls `AVAudioSession.setActive(true)` during playback — WebKit's out-of-process
/// GPU audio session (`com.apple.WebKit.GPU`) owns playback and Lock Screen Now Playing natively.
@MainActor
final class MediaBackgroundingEngine {
    static let mediaBridgeHandlerName = "sinkMediaBridge"

    private let cachedMediaScriptSource: String
    private let cachedFindScriptSource: String

    private var backgroundGuardTask: UIBackgroundTaskIdentifier = .invalid
    private var backgroundGuardEndWorkItem: DispatchWorkItem?
    private var pendingResumeWorkItems: [DispatchWorkItem] = []
    private var lastWillResignAt: Date = .distantPast
    private var lastDidEnterBackgroundAt: Date = .distantPast
    private var lastDidBecomeActiveAt: Date = .distantPast
    private var lastProtectedDataLockAt: Date = .distantPast

    init() {
        self.cachedMediaScriptSource = Self.loadBundledScript(named: "MediaBackgroundingScript")
        self.cachedFindScriptSource = Self.loadBundledScript(named: "FindInPageScript")
    }

    func makeMediaBackgroundingUserScript(settings: BrowserSettings) -> WKUserScript {
        let configJSON: String
        if
            let data = try? JSONSerialization.data(withJSONObject: settings.mediaScriptConfigDictionary),
            let str = String(data: data, encoding: .utf8)
        {
            configJSON = str
        } else {
            configJSON = "{}"
        }

        let source = """
        window.__sinkBrowserInitialMediaConfig = \(configJSON);
        \(cachedMediaScriptSource)
        """

        // Critical: `forMainFrameOnly: false` and `in: .page` injects into EVERY cross-origin iframe
        // (including YouTube embeds) in the same JS context as the site — mirroring Brave iOS.
        return WKUserScript(
            source: source,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: false,
            in: .page
        )
    }

    func makeFindInPageUserScript() -> WKUserScript {
        WKUserScript(
            source: cachedFindScriptSource,
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true,
            in: .page
        )
    }

    /// Pushes updated Settings flags dynamically into already-loaded pages & child iframes.
    func pushSettings(_ settings: BrowserSettings, to webViews: [WKWebView]) {
        guard
            let data = try? JSONSerialization.data(withJSONObject: settings.mediaScriptConfigDictionary),
            let json = String(data: data, encoding: .utf8)
        else { return }

        let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.configure(\(json));"
        for webView in webViews {
            webView.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
        }
    }

    /// Mirrors Brave PR #40830 (`willResignActive`): snapshot which `<video>`/`<audio>` elements
    /// are currently playing BEFORE iOS suspends the scene and hold a short `UIBackgroundTask`
    /// so iOS does not freeze WebContent IPC mid-lock if audio briefly hiccups.
    func handleWillResignActive(settings: BrowserSettings, webViews: [WKWebView]) {
        guard settings.backgroundAudioEnabled else { return }
        let now = Date()
        guard now.timeIntervalSince(lastWillResignAt) > 0.15 else { return }
        lastWillResignAt = now

        beginTransientBackgroundGuardTask(durationSeconds: 4.5)
        let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.prepareForBackground();"
        for webView in webViews {
            webView.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
        }
    }

    /// Mirrors Brave PR #40830 (`didEnterBackground`): keep a brief background task alive while
    /// gently nudging any playing `<video>` that WebKit C++ auto-paused during lock/GPU detach,
    /// without stealing `AVAudioSession` from WebKit GPU.
    func handleDidEnterBackground(settings: BrowserSettings, webViews: [WKWebView]) {
        guard settings.backgroundAudioEnabled else { return }
        let now = Date()
        guard now.timeIntervalSince(lastDidEnterBackgroundAt) > 0.15 else { return }
        lastDidEnterBackgroundAt = now

        beginTransientBackgroundGuardTask(durationSeconds: 4.5)
        let prepareJS = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.prepareForBackground();"
        for webView in webViews {
            webView.evaluateJavaScript(prepareJS, in: nil, in: .page, completionHandler: nil)
        }

        guard settings.backgroundResumeGuard250ms else { return }
        scheduleResumeNudges(
            js: "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.resumeAfterBackground();",
            delaysMs: [100, 320, 800, 1600, 2600],
            webViews: webViews
        )
    }

    /// Fires when iOS engages device lock (`protectedDataWillBecomeUnavailableNotification`),
    /// which can trigger a second WebKit media pause wave after `didEnterBackground`.
    func handleProtectedDataWillLock(settings: BrowserSettings, webViews: [WKWebView]) {
        guard settings.backgroundAudioEnabled else { return }
        let now = Date()
        guard now.timeIntervalSince(lastProtectedDataLockAt) > 0.25 else { return }
        lastProtectedDataLockAt = now

        beginTransientBackgroundGuardTask(durationSeconds: 3.5)
        let prepareJS = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.prepareForBackground();"
        for webView in webViews {
            webView.evaluateJavaScript(prepareJS, in: nil, in: .page, completionHandler: nil)
        }

        guard settings.backgroundResumeGuard250ms else { return }
        scheduleResumeNudges(
            js: "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.resumeAfterBackground();",
            delaysMs: [140, 480, 1200],
            webViews: webViews,
            replaceExisting: false
        )
    }

    /// Guards the lock -> unlock (`didBecomeActive`) transition: end any lingering background guard
    /// task and resume immediately if WebKit C++ emitted a spurious pause while returning to foreground.
    func handleDidBecomeActive(settings: BrowserSettings, webViews: [WKWebView]) {
        let now = Date()
        guard now.timeIntervalSince(lastDidBecomeActiveAt) > 0.15 else { return }
        lastDidBecomeActiveAt = now

        cancelPendingResumeNudges()
        endTransientBackgroundGuardTask()

        guard settings.backgroundAudioEnabled, settings.preventWebKitAutoPause else { return }
        scheduleResumeNudges(
            js: "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.resumeAfterForeground();",
            delaysMs: [80, 350],
            webViews: webViews
        )
    }

    private func scheduleResumeNudges(
        js: String,
        delaysMs: [Int],
        webViews: [WKWebView],
        replaceExisting: Bool = true
    ) {
        if replaceExisting {
            cancelPendingResumeNudges()
        }
        for delayMs in delaysMs {
            let item = DispatchWorkItem { [weak self] in
                guard self != nil else { return }
                for webView in webViews {
                    webView.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
                }
            }
            pendingResumeWorkItems.append(item)
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(delayMs), execute: item)
        }
    }

    private func cancelPendingResumeNudges() {
        for item in pendingResumeWorkItems {
            item.cancel()
        }
        pendingResumeWorkItems.removeAll()
    }

    private func beginTransientBackgroundGuardTask(durationSeconds: TimeInterval) {
        backgroundGuardEndWorkItem?.cancel()
        backgroundGuardEndWorkItem = nil

        if backgroundGuardTask == .invalid {
            backgroundGuardTask = UIApplication.shared.beginBackgroundTask(
                withName: "SinkMediaBackgroundGuard"
            ) { [weak self] in
                Task { @MainActor in
                    self?.endTransientBackgroundGuardTask()
                }
            }
        }

        let endItem = DispatchWorkItem { [weak self] in
            self?.endTransientBackgroundGuardTask()
        }
        backgroundGuardEndWorkItem = endItem
        DispatchQueue.main.asyncAfter(deadline: .now() + durationSeconds, execute: endItem)
    }

    private func endTransientBackgroundGuardTask() {
        backgroundGuardEndWorkItem?.cancel()
        backgroundGuardEndWorkItem = nil
        if backgroundGuardTask != .invalid {
            let taskID = backgroundGuardTask
            backgroundGuardTask = .invalid
            UIApplication.shared.endBackgroundTask(taskID)
        }
    }

    private static func loadBundledScript(named name: String) -> String {
        if let url = Bundle.main.url(forResource: name, withExtension: "js"),
           let source = try? String(contentsOf: url, encoding: .utf8) {
            return source
        }
        assertionFailure("Missing bundled script \(name).js")
        return ""
    }
}
