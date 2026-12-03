import Combine
import Foundation
import SwiftUI
import WebKit

struct JSAlertRequest: Identifiable {
    let id = UUID()
    let title: String
    let message: String
    let isConfirm: Bool
    let onAlertDone: (() -> Void)?
    let onConfirmDone: ((Bool) -> Void)?
}

@MainActor
final class AppCoordinator: ObservableObject {
    let settings: BrowserSettings
    let mediaEngine: MediaBackgroundingEngine
    let nowPlayingBridge: NowPlayingBridge
    let contentBlocker: ContentBlockerManager
    let webViewFactory: BrowserWebViewFactory
    let tabManager: TabManager
    let bookmarksStore: BookmarksStore
    let historyStore: HistoryStore
    let downloadManager: DownloadManager
    let sinkExtension: SinkExtensionController

    // MARK: - Presented Sheets & Chrome State
    @Published var isTabSwitcherPresented: Bool = false
    @Published var isSinkExtensionPresented: Bool = false
    @Published var isBookmarksHistoryPresented: Bool = false
    @Published var isDownloadsPresented: Bool = false
    @Published var isSettingsPresented: Bool = false
    @Published var isSecurityPopoverPresented: Bool = false
    @Published var shareItems: [Any]? = nil

    // Find in Page
    @Published var isFindInPageActive: Bool = false
    @Published var findQuery: String = ""
    @Published var findCurrentIndex: Int = 0
    @Published var findTotalMatches: Int = 0

    // Toast & JS Dialogs
    @Published var toastMessage: String?
    @Published var jsAlertRequest: JSAlertRequest?

    private var cancellables: Set<AnyCancellable> = []
    private var toastDismissTask: Task<Void, Never>?

    init() {
        let settings = BrowserSettings()
        let mediaEngine = MediaBackgroundingEngine()
        let nowPlayingBridge = NowPlayingBridge()
        let contentBlocker = ContentBlockerManager()
        let factory = BrowserWebViewFactory(
            mediaEngine: mediaEngine,
            nowPlayingBridge: nowPlayingBridge,
            contentBlocker: contentBlocker
        )
        let tabManager = TabManager(factory: factory, settings: settings)
        let sinkExtension = SinkExtensionController(
            factory: factory,
            settings: settings,
            nowPlayingBridge: nowPlayingBridge
        )

        self.settings = settings
        self.mediaEngine = mediaEngine
        self.nowPlayingBridge = nowPlayingBridge
        self.contentBlocker = contentBlocker
        self.webViewFactory = factory
        self.tabManager = tabManager
        self.bookmarksStore = BookmarksStore()
        self.historyStore = HistoryStore()
        self.downloadManager = DownloadManager()
        self.sinkExtension = sinkExtension

        wireObservers()
        Task {
            _ = await contentBlocker.prepareRuleListIfNeeded()
        }
    }

    private func wireObservers() {
        nowPlayingBridge.onWebViewMediaStateChanged = { [weak self] webView, isPlaying in
            self?.tabManager.updateMediaIndicator(for: webView, isPlaying: isPlaying)
        }

        // Propagate Background Audio settings changes live to all open WKWebViews
        settings.objectWillChange
            .debounce(for: .milliseconds(150), scheduler: RunLoop.main)
            .sink { [weak self] _ in
                guard let self else { return }
                self.mediaEngine.pushSettings(self.settings, to: self.allWebViewsIncludingSink)
            }
            .store(in: &cancellables)
    }

    var allWebViewsIncludingSink: [WKWebView] {
        var views = tabManager.allActiveWebViews
        if let sinkWV = sinkExtension.sinkWebView {
            views.append(sinkWV)
        }
        return views
    }

    func handleScenePhaseChange(_ phase: ScenePhase) {
        switch phase {
        case .background:
            tabManager.currentTab.captureSnapshot()
            mediaEngine.handleDidEnterBackground(settings: settings, webViews: allWebViewsIncludingSink)
        case .active:
            if settings.backgroundAudioEnabled && (sinkExtension.player.isPlaying || nowPlayingBridge.latestMedia?.isPlaying == true) {
                AudioSessionManager.shared.activatePlaybackSession()
            }
        case .inactive:
            break
        @unknown default:
            break
        }
    }

    func handleIncomingURL(_ url: URL) {
        if url.scheme?.lowercased() == "sinkbrowser" {
            if url.host == "sink" {
                openSinkExtension(tab: .player)
                return
            }
            if url.host == "import",
               let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
               let target = comps.queryItems?.first(where: { $0.name == "url" })?.value {
                openSinkExtensionAndImport(urlString: target)
                return
            }
        }
        tabManager.createTab(url: url, isPrivate: false, select: true)
    }

    // MARK: - Sink Extension Actions

    func openSinkExtension(tab: SinkExtensionController.ExtensionTab = .player) {
        _ = sinkExtension.ensureSinkWebViewLoaded()
        sinkExtension.selectedTab = tab
        isSinkExtensionPresented = true
    }

    func openSinkExtensionAndImport(urlString: String) {
        _ = sinkExtension.ensureSinkWebViewLoaded()
        sinkExtension.selectedTab = .importLink
        isSinkExtensionPresented = true
        Task {
            await sinkExtension.importURL(urlString)
        }
    }

    func openSinkInBrowserTab() {
        isSinkExtensionPresented = false
        tabManager.createTab(url: settings.sinkBaseURL, isPrivate: false, select: true)
    }

    // MARK: - Find in Page

    func openFindInPage() {
        isFindInPageActive = true
        findQuery = ""
        findCurrentIndex = 0
        findTotalMatches = 0
    }

    func closeFindInPage() {
        isFindInPageActive = false
        findQuery = ""
        findCurrentIndex = 0
        findTotalMatches = 0
        tabManager.currentTab.webView?.evaluateJavaScript(
            "window.__sinkFindInPage && window.__sinkFindInPage.clear();",
            in: nil,
            in: .page,
            completionHandler: nil
        )
    }

    func performFind(query: String) {
        findQuery = query
        guard let webView = tabManager.currentTab.webView else { return }
        let escaped = (try? JSONSerialization.data(withJSONObject: [query]))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
        let js = "window.__sinkFindInPage ? window.__sinkFindInPage.find(\(escaped)[0]) : {total:0,current:0};"
        webView.evaluateJavaScript(js, in: nil, in: .page) { [weak self] result in
            if case .success(let value) = result {
                Task { @MainActor in
                    self?.applyFindResult(value)
                }
            }
        }
    }

    func findNextMatch() {
        tabManager.currentTab.webView?.evaluateJavaScript(
            "window.__sinkFindInPage ? window.__sinkFindInPage.next() : {total:0,current:0};",
            in: nil,
            in: .page
        ) { [weak self] result in
            if case .success(let value) = result {
                Task { @MainActor in
                    self?.applyFindResult(value)
                }
            }
        }
    }

    func findPreviousMatch() {
        tabManager.currentTab.webView?.evaluateJavaScript(
            "window.__sinkFindInPage ? window.__sinkFindInPage.previous() : {total:0,current:0};",
            in: nil,
            in: .page
        ) { [weak self] result in
            if case .success(let value) = result {
                Task { @MainActor in
                    self?.applyFindResult(value)
                }
            }
        }
    }

    private func applyFindResult(_ result: Any?) {
        guard let dict = result as? [String: Any] else { return }
        findTotalMatches = dict["total"] as? Int ?? 0
        findCurrentIndex = dict["current"] as? Int ?? 0
    }

    // MARK: - Privacy Cleanup

    func clearWebsiteData() {
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) { [weak self] in
            Task { @MainActor in
                self?.showToast("Кэш и cookies очищены")
            }
        }
    }

    // MARK: - Helpers

    func shareCurrentTab() {
        guard let url = tabManager.currentTab.url else { return }
        shareItems = [url]
    }

    func showToast(_ message: String) {
        toastDismissTask?.cancel()
        withAnimation(.easeOut(duration: 0.2)) {
            toastMessage = message
        }
        toastDismissTask = Task {
            try? await Task.sleep(nanoseconds: 2_300_000_000)
            guard !Task.isCancelled else { return }
            withAnimation(.easeIn(duration: 0.25)) {
                self.toastMessage = nil
            }
        }
    }

    func presentJSAlert(title: String, message: String, completion: @escaping () -> Void) {
        jsAlertRequest = JSAlertRequest(
            title: title,
            message: message,
            isConfirm: false,
            onAlertDone: completion,
            onConfirmDone: nil
        )
    }

    func presentJSConfirm(title: String, message: String, completion: @escaping (Bool) -> Void) {
        jsAlertRequest = JSAlertRequest(
            title: title,
            message: message,
            isConfirm: true,
            onAlertDone: nil,
            onConfirmDone: completion
        )
    }
}
