import Combine
import Foundation
import WebKit

/// Brave-class media backgrounding engine for macOS WKWebView:
/// 1. Injects `MediaBackgroundingScript.js` at `.atDocumentStart` across **all frames** (`forMainFrameOnly: false`)
///    in the `.page` content world so YouTube, embeds, and custom web players keep playing when tabs switch,
///    windows minimize/hide, or the user switches Spaces.
/// 2. Coordinates with `MacBackgroundActivityManager` (App Nap guard) instead of iOS `AVAudioSession`/`UIBackgroundTask`.
/// 3. Pushes live configuration updates dynamically to all open WKWebViews when Settings change.
/// 4. Drives Find-in-Page (`FindInPageScript.js`) across active web pages.
@MainActor
final class MediaBackgroundingEngine: ObservableObject {
    nonisolated static let mediaBridgeHandlerName = "sinkMediaBridge"

    private let settings: BrowserSettings
    private let activityManager: MacBackgroundActivityManager

    private lazy var mediaScriptSource: String = {
        Self.loadBundledScript(named: "MediaBackgroundingScript")
    }()

    private lazy var findInPageScriptSource: String = {
        Self.loadBundledScript(named: "FindInPageScript")
    }()

    init(
        settings: BrowserSettings,
        activityManager: MacBackgroundActivityManager = .shared
    ) {
        self.settings = settings
        self.activityManager = activityManager
    }

    func installScripts(into controller: WKUserContentController) {
        let initialConfigJS = """
        window.__sinkBrowserInitialMediaConfig = \(configJSONString());
        """
        controller.addUserScript(
            WKUserScript(
                source: initialConfigJS,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false,
                in: .page
            )
        )

        if !mediaScriptSource.isEmpty {
            controller.addUserScript(
                WKUserScript(
                    source: mediaScriptSource,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: false,
                    in: .page
                )
            )
        }

        if !findInPageScriptSource.isEmpty {
            controller.addUserScript(
                WKUserScript(
                    source: findInPageScriptSource,
                    injectionTime: .atDocumentEnd,
                    forMainFrameOnly: true,
                    in: .page
                )
            )
        }
    }

    func applySettings(to webViews: [WKWebView]) {
        activityManager.configure(preventAppNap: settings.backgroundAudioEnabled && settings.preventAppNapForAudio)
        let js = """
        (function() {
          if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.configure) {
            window.__sinkBrowserMediaGuard.configure(\(configJSONString()));
          }
        })();
        """
        for wv in webViews {
            wv.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func handleAppResignedOrHidden(webViews: [WKWebView]) {
        guard settings.backgroundAudioEnabled else { return }
        if settings.preventAppNapForAudio {
            activityManager.ensureMediaActivityHeld()
        }

        let js = """
        (function() {
          if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.onBackground) {
            window.__sinkBrowserMediaGuard.onBackground();
          }
        })();
        """
        for wv in webViews {
            wv.evaluateJavaScript(js, completionHandler: nil)
        }

        // Gentle post-hide/sleep nudges in case a page's visibility listener paused playback anyway
        let delays: [TimeInterval] = [0.25, 0.9]
        for delay in delays {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, self.settings.backgroundAudioEnabled else { return }
                let nudgeJS = """
                (function() {
                  if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.nudge) {
                    window.__sinkBrowserMediaGuard.nudge();
                  }
                })();
                """
                for wv in webViews {
                    wv.evaluateJavaScript(nudgeJS, completionHandler: nil)
                }
            }
        }
    }

    func handleAppBecameActiveOrWoke(webViews: [WKWebView]) {
        guard settings.backgroundAudioEnabled else { return }
        if settings.preventAppNapForAudio {
            activityManager.ensureMediaActivityHeld()
        }
        let js = """
        (function() {
          if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.onForeground) {
            window.__sinkBrowserMediaGuard.onForeground();
          }
        })();
        """
        for wv in webViews {
            wv.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func nudgeActivePlayback(in webView: WKWebView) {
        guard settings.backgroundAudioEnabled else { return }
        let js = """
        (function() {
          if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.nudge) {
            window.__sinkBrowserMediaGuard.nudge();
          }
        })();
        """
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func sendTrackCommand(_ action: String, in webView: WKWebView) {
        let escaped = action
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
        let js = """
        (function() {
          if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.handleRemoteCommand) {
            window.__sinkBrowserMediaGuard.handleRemoteCommand('\(escaped)');
          }
        })();
        """
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: - Find in Page

    struct FindResult {
        let count: Int
        let active: Int
    }

    func findInPage(query: String, in webView: WKWebView) async -> FindResult {
        guard let encodedData = try? JSONSerialization.data(withJSONObject: [query]),
              let encodedArray = String(data: encodedData, encoding: .utf8) else {
            return FindResult(count: 0, active: 0)
        }
        let js = "window.__sinkFindInPage ? window.__sinkFindInPage.find((\(encodedArray))[0]) : {count: 0, active: 0}"
        return await evalFind(js: js, in: webView)
    }

    func findNext(in webView: WKWebView) async -> FindResult {
        await evalFind(js: "window.__sinkFindInPage ? window.__sinkFindInPage.next() : {count: 0, active: 0}", in: webView)
    }

    func findPrevious(in webView: WKWebView) async -> FindResult {
        await evalFind(js: "window.__sinkFindInPage ? window.__sinkFindInPage.prev() : {count: 0, active: 0}", in: webView)
    }

    func clearFind(in webView: WKWebView) {
        webView.evaluateJavaScript("window.__sinkFindInPage && window.__sinkFindInPage.clear();", completionHandler: nil)
    }

    private func evalFind(js: String, in webView: WKWebView) async -> FindResult {
        await withCheckedContinuation { continuation in
            webView.evaluateJavaScript(js) { value, _ in
                if let dict = value as? [String: Any] {
                    let count = (dict["count"] as? NSNumber)?.intValue ?? 0
                    let active = (dict["active"] as? NSNumber)?.intValue ?? 0
                    continuation.resume(returning: FindResult(count: count, active: active))
                } else {
                    continuation.resume(returning: FindResult(count: 0, active: 0))
                }
            }
        }
    }

    // MARK: - Config JSON

    private func configJSONString() -> String {
        let dict: [String: Bool] = [
            "enabled": settings.backgroundAudioEnabled,
            "spoofVisibility": settings.backgroundAudioEnabled && settings.spoofPageVisibility,
            "preventWebKitPause": settings.backgroundAudioEnabled && settings.preventWebKitAutoPause,
            "protectPiP": settings.backgroundAudioEnabled && settings.protectPictureInPicture,
            "bridgeNowPlaying": settings.backgroundAudioEnabled && settings.lockScreenNowPlayingBridge,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              let json = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return json
    }

    private static func loadBundledScript(named name: String) -> String {
        if let url = Bundle.main.url(forResource: name, withExtension: "js"),
           let contents = try? String(contentsOf: url, encoding: .utf8) {
            return contents
        }
        return ""
    }
}
