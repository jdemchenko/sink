import Foundation
import WebKit

@MainActor
final class BrowserWebViewFactory {
    private let mediaEngine: MediaBackgroundingEngine
    private let nowPlayingBridge: NowPlayingBridge
    private let contentBlocker: ContentBlockerManager

    /// Shared process pool so cookies/auth sessions (e.g. Telegram login on Sink) stay consistent
    /// between normal browsing tabs and the embedded Sink extension web view.
    private let sharedProcessPool = WKProcessPool()

    init(
        mediaEngine: MediaBackgroundingEngine,
        nowPlayingBridge: NowPlayingBridge,
        contentBlocker: ContentBlockerManager
    ) {
        self.mediaEngine = mediaEngine
        self.nowPlayingBridge = nowPlayingBridge
        self.contentBlocker = contentBlocker
    }

    func makeBrowserWebView(
        isPrivate: Bool,
        isDesktopMode: Bool,
        settings: BrowserSettings
    ) -> WKWebView {
        let config = makeBaseConfiguration(isPrivate: isPrivate, settings: settings)
        let webView = WKWebView(frame: .zero, configuration: config)
        configureWebViewDefaults(webView, isDesktopMode: isDesktopMode)
        return webView
    }

    func makeSinkExtensionWebView(
        settings: BrowserSettings,
        sinkMessageHandler: WKScriptMessageHandler,
        sinkBridgeScriptSource: String
    ) -> WKWebView {
        let config = makeBaseConfiguration(isPrivate: false, settings: settings)
        let controller = config.userContentController

        let bridgeScript = WKUserScript(
            source: sinkBridgeScriptSource,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true,
            in: .page
        )
        controller.addUserScript(bridgeScript)
        controller.add(WeakScriptMessageHandler(delegate: sinkMessageHandler), name: "sinkExtensionBridge")

        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 760), configuration: config)
        configureWebViewDefaults(webView, isDesktopMode: false)
        return webView
    }

    private func makeBaseConfiguration(isPrivate: Bool, settings: BrowserSettings) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.processPool = sharedProcessPool
        config.websiteDataStore = isPrivate ? .nonPersistent() : .default()

        // Critical WebKit media flags for inline + background + PiP playback
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let prefs = WKWebpagePreferences()
        prefs.allowsContentJavaScript = true
        config.defaultWebpagePreferences = prefs

        let contentController = WKUserContentController()
        // Brave-class all-frames media backgrounding (`forMainFrameOnly: false`, `.page` world)
        contentController.addUserScript(mediaEngine.makeMediaBackgroundingUserScript(settings: settings))
        contentController.addUserScript(mediaEngine.makeFindInPageUserScript())
        contentController.add(
            WeakScriptMessageHandler(delegate: nowPlayingBridge),
            name: MediaBackgroundingEngine.mediaBridgeHandlerName
        )

        if settings.trackerBlockingEnabled, let ruleList = contentBlocker.compiledRuleList {
            contentController.add(ruleList)
        }

        config.userContentController = contentController
        return config
    }

    private func configureWebViewDefaults(_ webView: WKWebView, isDesktopMode: Bool) {
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = true
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .automatic
        applyUserAgent(to: webView, desktopMode: isDesktopMode)
    }

    func applyUserAgent(to webView: WKWebView, desktopMode: Bool) {
        if desktopMode {
            webView.customUserAgent =
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
        } else {
            // Standard mobile Safari user agent improves compatibility with YouTube, Spotify & Yandex
            webView.customUserAgent = nil
        }
    }
}
