import AppKit
import Combine
import Foundation
import WebKit

@MainActor
final class BrowserTab: ObservableObject, Identifiable {
    let id: UUID
    let isPrivate: Bool
    let createdAt: Date

    @Published var title: String
    @Published var url: URL?
    @Published var isLoading: Bool = false
    @Published var estimatedProgress: Double = 0
    @Published var canGoBack: Bool = false
    @Published var canGoForward: Bool = false
    @Published var hasOnlySecureContent: Bool = true
    @Published var isDesktopMode: Bool
    @Published var isPinned: Bool = false
    @Published var pageZoom: CGFloat = 1.0
    @Published var snapshot: NSImage?
    @Published var lastErrorMessage: String?
    @Published var isPlayingMedia: Bool = false
    @Published var activeMediaTitle: String?
    @Published var detectedMusicLink: DetectedMusicLink?

    private(set) var webView: WKWebView?
    private var observations: [NSKeyValueObservation] = []

    var isStartPage: Bool {
        url == nil
    }

    var displayTitle: String {
        if !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return title
        }
        if let host = url?.host {
            return host.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression)
        }
        return isPrivate ? "Приватная вкладка" : "Новая вкладка"
    }

    var displayHost: String {
        guard let url else { return "" }
        return url.host?.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression) ?? url.absoluteString
    }

    init(
        id: UUID = UUID(),
        url: URL? = nil,
        title: String = "",
        isPrivate: Bool = false,
        isDesktopMode: Bool = true,
        isPinned: Bool = false
    ) {
        self.id = id
        self.url = url
        self.title = title
        self.isPrivate = isPrivate
        self.isDesktopMode = isDesktopMode
        self.isPinned = isPinned
        self.createdAt = Date()
        self.detectedMusicLink = MusicLinkDetector.detect(url: url)
    }

    func attachWebView(_ webView: WKWebView) {
        detachWebView()
        self.webView = webView
        webView.pageZoom = pageZoom

        observations = [
            webView.observe(\.title, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    guard let self else { return }
                    if let t = wv.title, !t.isEmpty {
                        self.title = t
                    }
                }
            },
            webView.observe(\.url, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    guard let self else { return }
                    self.url = wv.url
                    self.detectedMusicLink = MusicLinkDetector.detect(url: wv.url)
                }
            },
            webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    self?.estimatedProgress = wv.estimatedProgress
                }
            },
            webView.observe(\.isLoading, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    self?.isLoading = wv.isLoading
                }
            },
            webView.observe(\.canGoBack, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    self?.canGoBack = wv.canGoBack
                }
            },
            webView.observe(\.canGoForward, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    self?.canGoForward = wv.canGoForward
                }
            },
            webView.observe(\.hasOnlySecureContent, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    self?.hasOnlySecureContent = wv.hasOnlySecureContent
                }
            },
        ]
    }

    func detachWebView() {
        observations.forEach { $0.invalidate() }
        observations.removeAll()
        webView = nil
    }

    func setZoom(_ newZoom: CGFloat) {
        let clamped = min(max(newZoom, 0.5), 3.0)
        pageZoom = clamped
        webView?.pageZoom = clamped
    }

    func captureSnapshot() {
        guard let webView, webView.bounds.width > 0, webView.bounds.height > 0 else { return }
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = 360
        webView.takeSnapshot(with: config) { [weak self] image, _ in
            guard let image else { return }
            Task { @MainActor in
                self?.snapshot = image
            }
        }
    }

    func destroy() {
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        detachWebView()
    }
}
