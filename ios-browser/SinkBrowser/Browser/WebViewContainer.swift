import SwiftUI
import UIKit
import WebKit

struct WebViewContainer: UIViewRepresentable {
    @ObservedObject var tab: BrowserTab
    @ObservedObject var coordinator: AppCoordinator

    func makeCoordinator() -> DelegateCoordinator {
        DelegateCoordinator(tab: tab, app: coordinator)
    }

    func makeUIView(context: Context) -> UIView {
        let container = UIView(frame: .zero)
        container.backgroundColor = .systemBackground
        attachCurrentWebView(to: container, delegate: context.coordinator)
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.tab = tab
        attachCurrentWebView(to: uiView, delegate: context.coordinator)
    }

    private func attachCurrentWebView(to container: UIView, delegate: DelegateCoordinator) {
        let webView = coordinator.tabManager.ensureWebView(for: tab)
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate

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

    @MainActor
    final class DelegateCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var tab: BrowserTab
        let app: AppCoordinator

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

            // Handle external schemes like mailto:, tel:, tg://
            if !["http", "https", "about", "data", "blob", "javascript"].contains(scheme) {
                if UIApplication.shared.canOpenURL(url) {
                    UIApplication.shared.open(url)
                }
                decisionHandler(.cancel)
                return
            }

            // Download attribute on <a>
            if navigationAction.shouldPerformDownload {
                decisionHandler(.download)
                return
            }

            // HTTPS-first upgrade for top-level navigations
            if navigationAction.targetFrame?.isMainFrame == true,
               let upgraded = app.tabManager.httpsPolicy.shouldUpgradeToHTTPS(
                   url,
                   httpsFirstEnabled: app.settings.httpsFirstEnabled
               ) {
                app.settings.httpsUpgradesCount += 1
                decisionHandler(.cancel)
                webView.load(URLRequest(url: upgraded))
                return
            }

            decisionHandler(.allow)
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
            if let http = navigationResponse.response as? HTTPURLResponse,
               let disposition = http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased(),
               disposition.contains("attachment") {
                decisionHandler(.download)
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            app.downloadManager.track(download: download)
            app.showToast("Загрузка началась")
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            let suggested = navigationResponse.response.suggestedFilename
            app.downloadManager.track(download: download, suggestedFilename: suggested)
            app.showToast("Загрузка: \(suggested ?? "файл")")
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            tab.lastError = nil
            if !tab.isPrivate, let url = webView.url, url.scheme?.hasPrefix("http") == true {
                app.historyStore.record(title: webView.title ?? url.host ?? "", url: url)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let nsErr = error as NSError
            if nsErr.code == NSURLErrorCancelled { return }

            // Automatic HTTP fallback if an HTTPS-upgraded host fails TLS handshake
            if let failingURL = nsErr.userInfo[NSURLErrorFailingURLErrorKey] as? URL,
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

            tab.lastError = error.localizedDescription
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            let nsErr = error as NSError
            if nsErr.code == NSURLErrorCancelled { return }
            tab.lastError = error.localizedDescription
        }

        // MARK: - WKUIDelegate

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            guard let url = navigationAction.request.url else { return nil }
            if app.settings.blockPopups && navigationAction.navigationType == .other {
                app.settings.blockedTrackersCount += 1
                app.showToast("Всплывающее окно заблокировано")
                return nil
            }
            // Open target="_blank" links in a new browser tab
            app.tabManager.createTab(url: url, isPrivate: tab.isPrivate, select: true)
            return nil
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            app.presentJSAlert(title: frame.request.url?.host ?? "Страница", message: message, completion: completionHandler)
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            app.presentJSConfirm(title: frame.request.url?.host ?? "Подтверждение", message: message, completion: completionHandler)
        }
    }
}
