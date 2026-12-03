import AppKit
import SwiftUI
import WebKit

/// Hosts the active tab's live `WKWebView` inside an `NSView` container so switching tabs or
/// opening drawers never destroys or reloads the underlying web page or interrupts playback.
struct WebViewContainer: NSViewRepresentable {
    let webView: WKWebView

    func makeNSView(context: Context) -> NSView {
        let container = NSView(frame: .zero)
        container.wantsLayer = true
        embed(webView, in: container)
        return container
    }

    func updateNSView(_ container: NSView, context: Context) {
        if container.subviews.first !== webView {
            container.subviews.forEach { $0.removeFromSuperview() }
            embed(webView, in: container)
        }
    }

    private func embed(_ webView: WKWebView, in container: NSView) {
        webView.removeFromSuperview()
        webView.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            webView.topAnchor.constraint(equalTo: container.topAnchor),
            webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
    }
}

@MainActor
final class TabWebViewDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    weak var tab: BrowserTab?
    weak var tabManager: TabManager?
    let settings: BrowserSettings
    let httpsPolicy: HTTPSUpgradePolicy
    weak var historyStore: HistoryStore?
    weak var downloadManager: DownloadManager?
    weak var contentBlocker: ContentBlockerManager?

    private var pendingHTTPSFallbackURL: URL?

    init(
        tab: BrowserTab,
        tabManager: TabManager,
        settings: BrowserSettings,
        httpsPolicy: HTTPSUpgradePolicy,
        historyStore: HistoryStore?,
        downloadManager: DownloadManager?,
        contentBlocker: ContentBlockerManager?
    ) {
        self.tab = tab
        self.tabManager = tabManager
        self.settings = settings
        self.httpsPolicy = httpsPolicy
        self.historyStore = historyStore
        self.downloadManager = downloadManager
        self.contentBlocker = contentBlocker
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        if let tab {
            preferences.preferredContentMode = tab.isDesktopMode ? .desktop : .mobile
        }

        guard let url = navigationAction.request.url else {
            decisionHandler(.allow, preferences)
            return
        }

        if navigationAction.shouldPerformDownload {
            decisionHandler(.download, preferences)
            return
        }

        if let scheme = url.scheme?.lowercased(), !["http", "https", "about", "data", "blob", "javascript"].contains(scheme) {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel, preferences)
            return
        }

        if navigationAction.targetFrame?.isMainFrame == true,
           settings.httpsFirstEnabled,
           let upgraded = httpsPolicy.shouldUpgradeToHTTPS(url, httpsFirstEnabled: true) {
            pendingHTTPSFallbackURL = url
            tabManager?.onHTTPSUpgraded?()
            decisionHandler(.cancel, preferences)
            var req = navigationAction.request
            req.url = upgraded
            webView.load(req)
            return
        }

        if navigationAction.targetFrame == nil {
            if settings.trackerBlockingEnabled && ContentBlockerManager.isKnownAdOrPopupHost(url.host ?? "") {
                tabManager?.onPopupBlocked?()
                decisionHandler(.cancel, preferences)
                return
            }
            if settings.blockPopups && navigationAction.navigationType == .other {
                tabManager?.onPopupBlocked?()
                decisionHandler(.cancel, preferences)
                return
            }
            tabManager?.createTab(url: url, isPrivate: tab?.isPrivate, select: true)
            decisionHandler(.cancel, preferences)
            return
        }

        decisionHandler(.allow, preferences)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloadManager?.track(download: download)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        downloadManager?.track(download: download)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        tab?.lastErrorMessage = nil
        pendingHTTPSFallbackURL = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let tab, let url = webView.url else { return }
        tab.lastErrorMessage = nil
        tab.detectedMusicLink = MusicLinkDetector.detect(url: url)
        if !tab.isPrivate {
            historyStore?.recordVisit(title: webView.title ?? url.host ?? url.absoluteString, url: url)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 {
            return
        }

        if let fallback = pendingHTTPSFallbackURL,
           let host = fallback.host,
           HTTPSUpgradePolicy.isLikelyHTTPSUpgradeFailure(error) {
            pendingHTTPSFallbackURL = nil
            httpsPolicy.markHostDowngraded(host)
            webView.load(URLRequest(url: fallback))
            return
        }

        tab?.lastErrorMessage = error.localizedDescription
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        tab?.lastErrorMessage = error.localizedDescription
    }

    // MARK: - WKUIDelegate

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            if settings.trackerBlockingEnabled && ContentBlockerManager.isKnownAdOrPopupHost(url.host ?? "") {
                tabManager?.onPopupBlocked?()
                return nil
            }
            if settings.blockPopups && navigationAction.navigationType == .other {
                tabManager?.onPopupBlocked?()
                return nil
            }
            tabManager?.createTab(url: url, isPrivate: tab?.isPrivate, select: true)
            return nil
        }

        if settings.blockPopups {
            tabManager?.onPopupBlocked?()
            return nil
        }
        let newTab = tabManager?.createTab(
            url: nil,
            isPrivate: tab?.isPrivate,
            select: true,
            existingConfiguration: configuration
        )
        return newTab?.webView
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = frame.request.url?.host ?? "Синк Браузер"
        alert.informativeText = message
        alert.addButton(withTitle: "ОК")
        alert.runModal()
        completionHandler()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = frame.request.url?.host ?? "Подтверждение"
        alert.informativeText = message
        alert.addButton(withTitle: "ОК")
        alert.addButton(withTitle: "Отмена")
        let response = alert.runModal()
        completionHandler(response == .alertFirstButtonReturn)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = frame.request.url?.host ?? "Ввод"
        alert.informativeText = prompt
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input
        alert.addButton(withTitle: "ОК")
        alert.addButton(withTitle: "Отмена")
        let response = alert.runModal()
        completionHandler(response == .alertFirstButtonReturn ? input.stringValue : nil)
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        panel.begin { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }
}
