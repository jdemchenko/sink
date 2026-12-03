import Foundation
import UIKit
import WebKit

@MainActor
final class BrowserWebViewFactory {
    private let mediaEngine: MediaBackgroundingEngine
    private let nowPlayingBridge: NowPlayingBridge
    private let contentBlocker: ContentBlockerManager

    /// Shared process pool so cookies/auth sessions (e.g. Google / Telegram login on Sink)
    /// stay consistent between normal browsing tabs and the embedded Sink extension web view.
    private let sharedProcessPool = WKProcessPool()

    /// Mobile Safari suffix appended to WebKit's native User-Agent so YouTube, Google Sign-In,
    /// Spotify, and Yandex Music serve full mobile Safari web apps instead of degraded in-app shells.
    private static let mobileSafariAppName = "Version/18.0 Mobile/15E148 Safari/604.1"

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
        let config = makeBaseConfiguration(isPrivate: isPrivate, settings: settings, includeContentBlocker: true)
        // Always initialize with a real non-zero screen frame so initial page JS/CSS
        // never reads 0x0 viewport dimensions before SwiftUI mounts the container.
        let initialFrame = Self.defaultViewportFrame()
        let webView = WKWebView(frame: initialFrame, configuration: config)
        configureWebViewDefaults(webView, isDesktopMode: isDesktopMode)
        return webView
    }

    func makeSinkExtensionWebView(
        settings: BrowserSettings,
        sinkMessageHandler: WKScriptMessageHandler,
        sinkBridgeScriptSource: String
    ) -> WKWebView {
        // Sink's embedded WebView runs local loopback SPA + YouTube IFrame.
        // We skip WKContentRuleList on the loopback WebView itself so `iframe_api` and local assets
        // never hit rule interference, while injecting `AdBlockerScript.js` (all frames) so child
        // YouTube embed iframes strip pre-roll/mid-roll ads when ad blocking is enabled in Settings.
        let config = makeBaseConfiguration(isPrivate: false, settings: settings, includeContentBlocker: false)
        let controller = config.userContentController

        controller.addUserScript(contentBlocker.makeAdBlockerUserScript(settings: settings))
        controller.add(
            WeakScriptMessageHandler(delegate: contentBlocker),
            name: ContentBlockerManager.adBlockerBridgeHandlerName
        )

        let bridgeScript = WKUserScript(
            source: sinkBridgeScriptSource,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true,
            in: .page
        )
        controller.addUserScript(bridgeScript)
        controller.add(WeakScriptMessageHandler(delegate: sinkMessageHandler), name: "sinkExtensionBridge")

        let webView = WKWebView(frame: Self.defaultViewportFrame(), configuration: config)
        configureWebViewDefaults(webView, isDesktopMode: false)
        return webView
    }

    func applyContentBlockerState(
        settings: BrowserSettings,
        to browserWebViews: [WKWebView],
        scriptTargetWebViews: [WKWebView]? = nil
    ) {
        contentBlocker.pushSettings(settings, to: scriptTargetWebViews ?? browserWebViews)
        let enabled = settings.trackerBlockingEnabled
        if let ruleList = contentBlocker.compiledRuleList {
            for webView in browserWebViews {
                let controller = webView.configuration.userContentController
                controller.remove(ruleList)
                if enabled {
                    controller.add(ruleList)
                }
            }
        } else if enabled {
            Task { @MainActor [weak self] in
                guard let self, let compiled = await self.contentBlocker.prepareRuleListIfNeeded() else { return }
                guard settings.trackerBlockingEnabled else { return }
                for webView in browserWebViews {
                    let controller = webView.configuration.userContentController
                    controller.remove(compiled)
                    controller.add(compiled)
                }
            }
        }
    }

    private func makeBaseConfiguration(
        isPrivate: Bool,
        settings: BrowserSettings,
        includeContentBlocker: Bool
    ) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.processPool = sharedProcessPool
        config.websiteDataStore = isPrivate ? .nonPersistent() : .default()
        config.applicationNameForUserAgent = Self.mobileSafariAppName

        // Critical WebKit media flags for inline + background + PiP playback
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let prefs = WKWebpagePreferences()
        prefs.allowsContentJavaScript = true
        prefs.preferredContentMode = .mobile
        config.defaultWebpagePreferences = prefs

        let contentController = WKUserContentController()
        // Brave-class all-frames media backgrounding (`forMainFrameOnly: false`, `.page` world)
        contentController.addUserScript(mediaEngine.makeMediaBackgroundingUserScript(settings: settings))
        contentController.addUserScript(mediaEngine.makeFindInPageUserScript())
        contentController.add(
            WeakScriptMessageHandler(delegate: nowPlayingBridge),
            name: MediaBackgroundingEngine.mediaBridgeHandlerName
        )

        if includeContentBlocker {
            contentController.addUserScript(contentBlocker.makeAdBlockerUserScript(settings: settings))
            contentController.add(
                WeakScriptMessageHandler(delegate: contentBlocker),
                name: ContentBlockerManager.adBlockerBridgeHandlerName
            )
            if settings.trackerBlockingEnabled, let ruleList = contentBlocker.compiledRuleList {
                contentController.add(ruleList)
            }
        }

        config.userContentController = contentController
        return config
    }

    private func configureWebViewDefaults(_ webView: WKWebView, isDesktopMode: Bool) {
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = true
        // Opaque WebView avoids per-frame CoreAnimation alpha blending and blank GPU compositing frames on video sites.
        webView.isOpaque = true
        webView.backgroundColor = .systemBackground
        webView.scrollView.backgroundColor = .systemBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .automatic
        applyUserAgent(to: webView, desktopMode: isDesktopMode)
    }

    func applyUserAgent(to webView: WKWebView, desktopMode: Bool) {
        if desktopMode {
            webView.customUserAgent =
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
            webView.configuration.defaultWebpagePreferences.preferredContentMode = .desktop
        } else {
            // Uses `config.applicationNameForUserAgent` ("Version/18.0 Mobile/15E148 Safari/604.1")
            webView.customUserAgent = nil
            webView.configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        }
    }

    private static func defaultViewportFrame() -> CGRect {
        let bounds = UIScreen.main.bounds
        if bounds.width > 0 && bounds.height > 0 {
            return bounds
        }
        return CGRect(x: 0, y: 0, width: 393, height: 852)
    }
}
