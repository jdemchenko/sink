import AppKit
import Foundation
import WebKit

@MainActor
final class BrowserWebViewFactory {
    private let settings: BrowserSettings
    private let mediaEngine: MediaBackgroundingEngine
    private let nowPlayingBridge: NowPlayingBridge
    private let contentBlocker: ContentBlockerManager

    /// Shared process pool so regular tabs share cookies, WebAuth, and cache cleanly.
    private let regularProcessPool = WKProcessPool()

    init(
        settings: BrowserSettings,
        mediaEngine: MediaBackgroundingEngine,
        nowPlayingBridge: NowPlayingBridge,
        contentBlocker: ContentBlockerManager
    ) {
        self.settings = settings
        self.mediaEngine = mediaEngine
        self.nowPlayingBridge = nowPlayingBridge
        self.contentBlocker = contentBlocker
    }

    func makeWebView(
        for tab: BrowserTab,
        existingConfiguration: WKWebViewConfiguration? = nil
    ) -> WKWebView {
        let config = existingConfiguration ?? makeConfiguration(isPrivate: tab.isPrivate, desktopMode: tab.isDesktopMode)
        let webView = buildConfiguredWebView(config: config, desktopMode: tab.isDesktopMode)
        webView.pageZoom = tab.pageZoom
        return webView
    }

    func makeBrowserWebView(
        isPrivate: Bool,
        isDesktopMode: Bool,
        settings: BrowserSettings
    ) -> WKWebView {
        let config = makeConfiguration(isPrivate: isPrivate, desktopMode: isDesktopMode)
        return buildConfiguredWebView(config: config, desktopMode: isDesktopMode)
    }

    /// Creates the persistent embedded Sink extension WebView with `SinkBridgeScript.js`,
    /// Brave-class media backgrounding across all frames, and shared `WKWebsiteDataStore.default()`
    /// so user sign-in cookies (including YouTube 18+) and SQLite-backed local SPA state stay synchronized.
    func makeSinkExtensionWebView(
        settings: BrowserSettings,
        sinkMessageHandler: WKScriptMessageHandler,
        sinkBridgeScriptSource: String
    ) -> WKWebView {
        let config = makeConfiguration(isPrivate: false, desktopMode: true)
        let controller = config.userContentController

        controller.removeScriptMessageHandler(forName: "sinkExtensionBridge")
        controller.add(sinkMessageHandler, name: "sinkExtensionBridge")

        if !sinkBridgeScriptSource.isEmpty {
            controller.addUserScript(
                WKUserScript(
                    source: sinkBridgeScriptSource,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true,
                    in: .page
                )
            )
        }

        return buildConfiguredWebView(config: config, desktopMode: true)
    }

    private func buildConfiguredWebView(config: WKWebViewConfiguration, desktopMode: Bool) -> WKWebView {
        let defaultSize = NSScreen.main?.visibleFrame.size ?? CGSize(width: 1280, height: 820)
        let webView = WKWebView(frame: CGRect(origin: .zero, size: defaultSize), configuration: config)
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = true
        webView.allowsMagnification = true
        webView.isInspectable = true

        if !desktopMode {
            webView.customUserAgent = Self.mobileSafariUserAgent
        }
        return webView
    }

    func makeConfiguration(isPrivate: Bool, desktopMode: Bool) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.processPool = isPrivate ? WKProcessPool() : regularProcessPool
        config.websiteDataStore = isPrivate ? .nonPersistent() : .default()
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.isElementFullscreenEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = !settings.blockPopups
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.defaultWebpagePreferences.preferredContentMode = desktopMode ? .desktop : .mobile
        config.applicationNameForUserAgent = "Version/18.0 Safari/605.1.15"

        let controller = config.userContentController
        mediaEngine.installScripts(into: controller)
        controller.removeScriptMessageHandler(forName: MediaBackgroundingEngine.mediaBridgeHandlerName)
        controller.add(nowPlayingBridge, name: MediaBackgroundingEngine.mediaBridgeHandlerName)

        controller.removeScriptMessageHandler(forName: ContentBlockerManager.adBlockerBridgeHandlerName)
        controller.add(contentBlocker, name: ContentBlockerManager.adBlockerBridgeHandlerName)
        controller.addUserScript(contentBlocker.makeAdBlockerUserScript(settings: settings))
        if settings.trackerBlockingEnabled, let ruleList = contentBlocker.compiledRuleList {
            controller.add(ruleList)
        }

        return config
    }

    static let mobileSafariUserAgent =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
}
