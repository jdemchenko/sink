import Foundation
import UIKit
import WebKit

@MainActor
final class BrowserTab: ObservableObject, Identifiable {
    let id: UUID
    let isPrivate: Bool

    @Published var url: URL?
    @Published var title: String
    @Published var isLoading: Bool = false
    @Published var estimatedProgress: Double = 0
    @Published var canGoBack: Bool = false
    @Published var canGoForward: Bool = false
    @Published var isSecureHTTPS: Bool = true
    @Published var isDesktopMode: Bool = false
    @Published var isPlayingMedia: Bool = false
    @Published var snapshot: UIImage?
    @Published var lastError: String?
    @Published var detectedMusicLink: DetectedMusicLink?

    /// Backed by a dedicated WKWebView once the tab navigates off the Start Page.
    var webView: WKWebView?
    private var observations: [NSKeyValueObservation] = []

    var isStartPage: Bool {
        url == nil
    }

    var displayHost: String {
        guard let url else { return "Новая вкладка" }
        return url.host?.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression) ?? url.absoluteString
    }

    init(id: UUID = UUID(), url: URL? = nil, title: String = "Новая вкладка", isPrivate: Bool = false, isDesktopMode: Bool = false) {
        self.id = id
        self.url = url
        self.title = title
        self.isPrivate = isPrivate
        self.isDesktopMode = isDesktopMode
    }

    func attachWebView(_ wv: WKWebView) {
        observations.removeAll()
        self.webView = wv

        observations.append(wv.observe(\.title, options: [.new]) { [weak self] webView, _ in
            Task { @MainActor in
                guard let self else { return }
                let t = webView.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if !t.isEmpty {
                    self.title = t
                } else if let host = webView.url?.host {
                    self.title = host
                }
            }
        })

        observations.append(wv.observe(\.url, options: [.new]) { [weak self] webView, _ in
            Task { @MainActor in
                guard let self else { return }
                self.url = webView.url
                self.isSecureHTTPS = webView.url?.scheme?.lowercased() == "https"
                self.detectedMusicLink = MusicLinkDetector.detect(url: webView.url)
            }
        })

        observations.append(wv.observe(\.isLoading, options: [.new]) { [weak self] webView, _ in
            Task { @MainActor in
                self?.isLoading = webView.isLoading
            }
        })

        observations.append(wv.observe(\.estimatedProgress, options: [.new]) { [weak self] webView, _ in
            Task { @MainActor in
                self?.estimatedProgress = webView.estimatedProgress
            }
        })

        observations.append(wv.observe(\.canGoBack, options: [.new]) { [weak self] webView, _ in
            Task { @MainActor in
                self?.canGoBack = webView.canGoBack
            }
        })

        observations.append(wv.observe(\.canGoForward, options: [.new]) { [weak self] webView, _ in
            Task { @MainActor in
                self?.canGoForward = webView.canGoForward
            }
        })
    }

    func captureSnapshot() {
        guard let webView, !isStartPage else { return }
        let config = WKSnapshotConfiguration()
        config.afterScreenUpdates = false
        webView.takeSnapshot(with: config) { [weak self] image, _ in
            guard let image else { return }
            Task { @MainActor in
                self?.snapshot = image
            }
        }
    }

    func tearDown() {
        observations.removeAll()
        webView?.stopLoading()
        webView = nil
    }
}

struct ClosedTabRecord: Identifiable {
    let id = UUID()
    let url: URL
    let title: String
    let closedAt: Date
}
