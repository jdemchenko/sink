import SwiftUI
import UIKit
import WebKit

/// Hosts the active tab's `WKWebView` cleanly inside SwiftUI.
/// Delegates are owned by `BrowserTab` (via `TabWebViewDelegate`) and wired at creation time
/// before the very first `load(...)` call, so navigation handling never drops during view updates.
struct WebViewContainer: UIViewRepresentable {
    @ObservedObject var tab: BrowserTab
    @ObservedObject var coordinator: AppCoordinator

    func makeUIView(context: Context) -> UIView {
        let container = UIView(frame: UIScreen.main.bounds)
        container.backgroundColor = .systemBackground
        attachCurrentWebView(to: container)
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        attachCurrentWebView(to: uiView)
    }

    private func attachCurrentWebView(to container: UIView) {
        let webView = coordinator.tabManager.ensureWebView(for: tab, app: coordinator)

        if webView.superview !== container {
            container.subviews.forEach { $0.removeFromSuperview() }
            webView.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(webView)
            NSLayoutConstraint.activate([
                webView.topAnchor.constraint(equalTo: container.topAnchor),
                webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
                webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
                webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            ])
        }
    }
}

/// Stable per-tab `WKNavigationDelegate` & `WKUIDelegate` retained by `BrowserTab`.
@MainActor
final class TabWebViewDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    weak var tab: BrowserTab?
    weak var app: AppCoordinator?
    private var lastTerminationReloadAt: Date = .distantPast

    private static let allowedWebSchemes: Set<String> = [
        "http", "https", "about", "data", "blob", "javascript",
    ]
    private static let userInitiatedExternalSchemes: Set<String> = [
        "mailto", "tel", "sms", "tg", "facetime", "facetime-audio", "maps",
    ]

    init(tab: BrowserTab, app: AppCoordinator) {
        self.tab = tab
        self.app = app
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }

        let scheme = url.scheme?.lowercased() ?? ""

        if !Self.allowedWebSchemes.contains(scheme) {
            // Only hand off explicit user taps on safe external schemes (mailto:, tel:, tg://).
            // Silently block app-hijack redirects (youtube://, vnd.youtube://, spotify://) so
            // media pages stay inside Sink Browser instead of bouncing out or breaking loads.
            if navigationAction.navigationType == .linkActivated,
               Self.userInitiatedExternalSchemes.contains(scheme),
               UIApplication.shared.canOpenURL(url) {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
            return
        }

        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }

        // HTTPS-first upgrade for top-level navigations (dispatched asynchronously to avoid re-entrant cancel)
        if let app,
           navigationAction.targetFrame?.isMainFrame == true,
           let upgraded = app.tabManager.httpsPolicy.shouldUpgradeToHTTPS(
               url,
               httpsFirstEnabled: app.settings.httpsFirstEnabled
           ) {
            app.settings.httpsUpgradesCount += 1
            decisionHandler(.cancel)
            Task { @MainActor in
                webView.load(URLRequest(url: upgraded))
            }
            return
        }

        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if navigationResponse.isForMainFrame {
            if !navigationResponse.canShowMIMEType {
                decisionHandler(.download)
                return
            }
            if let http = navigationResponse.response as? HTTPURLResponse,
               let disposition = http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased(),
               disposition.contains("attachment") {
                decisionHandler(.download)
                return
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        app?.downloadManager.track(download: download)
        app?.showToast("Загрузка началась")
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        let suggested = navigationResponse.response.suggestedFilename
        app?.downloadManager.track(download: download, suggestedFilename: suggested)
        app?.showToast("Загрузка: \(suggested ?? "файл")")
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        tab?.lastError = nil
        if let url = webView.url, url.absoluteString != "about:blank" {
            tab?.isStartPage = false
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let tab else { return }
        tab.lastError = nil
        if !tab.isPrivate, let url = webView.url, url.scheme?.hasPrefix("http") == true {
            app?.historyStore.record(title: webView.title ?? url.host ?? "", url: url)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsErr = error as NSError
        if Self.isBenignNavigationError(nsErr) { return }

        // Automatic HTTP fallback if an HTTPS-upgraded host fails TLS handshake
        if let app,
           let failingURL = nsErr.userInfo[NSURLErrorFailingURLErrorKey] as? URL,
           failingURL.scheme?.lowercased() == "https",
           let host = failingURL.host,
           [NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateUntrusted, NSURLErrorCannotConnectToHost].contains(nsErr.code) {
            app.tabManager.httpsPolicy.markHostDowngraded(host)
            var comps = URLComponents(url: failingURL, resolvingAgainstBaseURL: false)
            comps?.scheme = "http"
            if let fallbackURL = comps?.url {
                webView.load(URLRequest(url: fallbackURL))
                return
            }
        }

        tab?.lastError = error.localizedDescription
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let nsErr = error as NSError
        if Self.isBenignNavigationError(nsErr) { return }
        tab?.lastError = error.localizedDescription
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // Recover cleanly from iOS background memory termination instead of leaving a white page.
        let now = Date()
        guard now.timeIntervalSince(lastTerminationReloadAt) > 3.0 else { return }
        lastTerminationReloadAt = now
        webView.reload()
    }

    private static func isBenignNavigationError(_ error: NSError) -> Bool {
        if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled {
            return true
        }
        // WebKitErrorFrameLoadInterruptedByPolicyChange (102) & Plug-in handled load (204)
        if error.domain == "WebKitErrorDomain" && (error.code == 102 || error.code == 204) {
            return true
        }
        return false
    }

    // MARK: - WKUIDelegate

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard let app, let tab, let url = navigationAction.request.url else { return nil }
        let host = url.host?.lowercased() ?? ""
        let isAuthHost = host.contains("oauth.telegram.org") || host.contains("accounts.google.com") || host.contains("t.me")

        if !isAuthHost {
            if app.settings.trackerBlockingEnabled && ContentBlockerManager.isKnownAdOrPopupHost(host) {
                app.settings.blockedTrackersCount += 1
                app.showToast("Рекламное окно заблокировано")
                return nil
            }
            if app.settings.blockPopups && navigationAction.navigationType == .other {
                app.settings.blockedTrackersCount += 1
                app.showToast("Всплывающее окно заблокировано")
                return nil
            }
        }
        if url.scheme?.hasPrefix("http") == true {
            app.tabManager.createTab(url: url, isPrivate: tab.isPrivate, select: true)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        guard let app else {
            completionHandler()
            return
        }
        app.presentJSAlert(title: frame.request.url?.host ?? "Страница", message: message, completion: completionHandler)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        guard let app else {
            completionHandler(false)
            return
        }
        app.presentJSConfirm(title: frame.request.url?.host ?? "Подтверждение", message: message, completion: completionHandler)
    }
}
