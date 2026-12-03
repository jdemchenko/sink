import Foundation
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
/// and PR #40830-style background-transition resume guards across all active WKWebViews.
@MainActor
final class MediaBackgroundingEngine {
    static let mediaBridgeHandlerName = "sinkMediaBridge"

    private let cachedMediaScriptSource: String
    private let cachedFindScriptSource: String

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

    /// Mirrors Brave PR #40830: when the app transitions to background / lock screen,
    /// ensure AVAudioSession is active and re-nudge any playing `<video>` after 250ms & 700ms.
    func handleDidEnterBackground(settings: BrowserSettings, webViews: [WKWebView]) {
        guard settings.backgroundAudioEnabled else { return }
        AudioSessionManager.shared.activatePlaybackSession()

        guard settings.backgroundResumeGuard250ms else { return }
        let resumeJS = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.resumeAfterBackground();"

        for delayMs in [250, 700] {
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(delayMs)) {
                for webView in webViews {
                    webView.evaluateJavaScript(resumeJS, in: nil, in: .page, completionHandler: nil)
                }
            }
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
