import AppKit
import Combine
import Foundation
import WebKit

@MainActor
final class AppCoordinator: ObservableObject {
    let settings: BrowserSettings
    let httpsPolicy: HTTPSUpgradePolicy
    let activityManager: MacBackgroundActivityManager
    let mediaEngine: MediaBackgroundingEngine
    let nowPlayingBridge: NowPlayingBridge
    let contentBlocker: ContentBlockerManager
    let bookmarksStore: BookmarksStore
    let historyStore: HistoryStore
    let downloadManager: DownloadManager
    let webViewFactory: BrowserWebViewFactory
    let tabManager: TabManager
    let sinkExtension: SinkExtensionController

    // Desktop UI presentation state
    @Published var isSinkPanelPresented: Bool = false
    @Published var isBookmarksPresented: Bool = false
    @Published var isDownloadsPresented: Bool = false
    @Published var isSecurityPopoverPresented: Bool = false
    @Published var isFindInPagePresented: Bool = false
    @Published var isOnboardingPresented: Bool
    @Published var addressBarFocusTrigger: UUID = UUID()
    @Published var toastMessage: String?
    @Published var blockedAdsCount: Int = 0
    @Published var httpsUpgradesCount: Int = 0
    @Published var contentBlockerReady: Bool = false

    private var cancellables: Set<AnyCancellable> = []
    private var notificationObservers: [NSObjectProtocol] = []
    private var toastTask: Task<Void, Never>?

    init() {
        // Boot the on-device embedded Sink HTTP + SQLite server before any WebViews load.
        SinkEmbeddedServer.shared.ensureRunning()

        let settings = BrowserSettings()
        let httpsPolicy = HTTPSUpgradePolicy()
        let activityManager = MacBackgroundActivityManager.shared
        let mediaEngine = MediaBackgroundingEngine(settings: settings, activityManager: activityManager)
        let nowPlayingBridge = NowPlayingBridge()
        let contentBlocker = ContentBlockerManager()
        let bookmarksStore = BookmarksStore()
        let historyStore = HistoryStore()
        let downloadManager = DownloadManager()

        let factory = BrowserWebViewFactory(
            settings: settings,
            mediaEngine: mediaEngine,
            nowPlayingBridge: nowPlayingBridge,
            contentBlocker: contentBlocker
        )
        let tabManager = TabManager(
            settings: settings,
            webViewFactory: factory,
            httpsPolicy: httpsPolicy
        )
        tabManager.historyStore = historyStore
        tabManager.downloadManager = downloadManager
        tabManager.contentBlocker = contentBlocker

        let sinkExtension = SinkExtensionController(
            factory: factory,
            settings: settings,
            nowPlayingBridge: nowPlayingBridge
        )

        self.settings = settings
        self.httpsPolicy = httpsPolicy
        self.activityManager = activityManager
        self.mediaEngine = mediaEngine
        self.nowPlayingBridge = nowPlayingBridge
        self.contentBlocker = contentBlocker
        self.bookmarksStore = bookmarksStore
        self.historyStore = historyStore
        self.downloadManager = downloadManager
        self.webViewFactory = factory
        self.tabManager = tabManager
        self.sinkExtension = sinkExtension
        self.isOnboardingPresented = !settings.hasCompletedOnboarding

        sinkExtension.onOpenExternalURLInTab = { [weak self] url in
            self?.tabManager.createTab(url: url, isPrivate: false, select: true)
        }

        contentBlocker.onAdBlocked = { [weak self] delta in
            self?.blockedAdsCount += delta
        }
        tabManager.onPopupBlocked = { [weak self] in
            self?.blockedAdsCount += 1
        }
        tabManager.onHTTPSUpgraded = { [weak self] in
            self?.httpsUpgradesCount += 1
        }

        activityManager.configure(preventAppNap: settings.backgroundAudioEnabled && settings.preventAppNapForAudio)
        wireBindings()
        wireMacLifecycleObservers()

        Task {
            let compiled = await contentBlocker.prepareRuleListIfNeeded()
            contentBlockerReady = compiled != nil
            tabManager.updateContentBlockerAcrossTabs(enabled: settings.trackerBlockingEnabled)
        }

        if settings.sinkExtensionEnabled {
            _ = sinkExtension.ensureSinkWebViewLoaded()
        }
    }

    deinit {
        for observer in notificationObservers {
            NotificationCenter.default.removeObserver(observer)
            NSWorkspace.shared.notificationCenter.removeObserver(observer)
        }
    }

    // MARK: - Bindings & Lifecycle

    private func wireBindings() {
        let mediaPublishers: [AnyPublisher<Void, Never>] = [
            settings.$backgroundAudioEnabled.map { _ in () }.eraseToAnyPublisher(),
            settings.$spoofPageVisibility.map { _ in () }.eraseToAnyPublisher(),
            settings.$preventWebKitAutoPause.map { _ in () }.eraseToAnyPublisher(),
            settings.$protectPictureInPicture.map { _ in () }.eraseToAnyPublisher(),
            settings.$lockScreenNowPlayingBridge.map { _ in () }.eraseToAnyPublisher(),
            settings.$preventAppNapForAudio.map { _ in () }.eraseToAnyPublisher(),
        ]

        Publishers.MergeMany(mediaPublishers)
            .dropFirst()
            .debounce(for: .milliseconds(80), scheduler: RunLoop.main)
            .sink { [weak self] in
                guard let self else { return }
                self.mediaEngine.applySettings(to: self.allActiveWebViews())
            }
            .store(in: &cancellables)

        settings.$trackerBlockingEnabled
            .dropFirst()
            .sink { [weak self] enabled in
                self?.tabManager.updateContentBlockerAcrossTabs(enabled: enabled)
            }
            .store(in: &cancellables)

        settings.$blockPopups
            .dropFirst()
            .sink { [weak self] enabled in
                self?.tabManager.updatePopupBlockingAcrossTabs(enabled: enabled)
            }
            .store(in: &cancellables)

        settings.$sinkExtensionEnabled
            .dropFirst()
            .sink { [weak self] enabled in
                guard let self else { return }
                if enabled {
                    _ = self.sinkExtension.ensureSinkWebViewLoaded()
                } else {
                    self.isSinkPanelPresented = false
                }
            }
            .store(in: &cancellables)

        nowPlayingBridge.onWebViewMediaStateChanged = { [weak self] webView, isPlaying in
            guard let self else { return }
            if let tab = self.tabManager.allTabs.first(where: { $0.webView === webView }) {
                tab.isPlayingMedia = isPlaying
                tab.activeMediaTitle = isPlaying ? self.nowPlayingBridge.latestMedia?.title : nil
            }
        }

        // Propagate sub-store updates needed by root chrome
        tabManager.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)

        sinkExtension.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)

        downloadManager.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)
    }

    private func wireMacLifecycleObservers() {
        let nc = NotificationCenter.default
        let wnc = NSWorkspace.shared.notificationCenter

        let resign = nc.addObserver(
            forName: NSApplication.didResignActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleAppResignedOrHidden()
            }
        }

        let hide = nc.addObserver(
            forName: NSApplication.didHideNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleAppResignedOrHidden()
            }
        }

        let active = nc.addObserver(
            forName: NSApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleAppBecameActive()
            }
        }

        let screenSleep = wnc.addObserver(
            forName: NSWorkspace.screensDidSleepNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleAppResignedOrHidden()
            }
        }

        let wake = wnc.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleAppBecameActive()
            }
        }

        notificationObservers = [resign, hide, active, screenSleep, wake]
    }

    func handleAppResignedOrHidden() {
        mediaEngine.handleAppResignedOrHidden(webViews: allActiveWebViews())
        sinkExtension.handleAppDidEnterBackgroundForImport()
    }

    func handleAppBecameActive() {
        SinkEmbeddedServer.shared.ensureRunning()
        mediaEngine.handleAppBecameActiveOrWoke(webViews: allActiveWebViews())
        Task {
            await sinkExtension.resumeIncompleteImportIfNeeded()
        }
    }

    // MARK: - Actions

    func allActiveWebViews() -> [WKWebView] {
        var list = tabManager.allWebViews
        if let sinkWV = sinkExtension.sinkWebView {
            list.append(sinkWV)
        }
        if let ytWV = sinkExtension.youtubeAccountWebView {
            list.append(ytWV)
        }
        return list
    }

    func focusAddressBar() {
        addressBarFocusTrigger = UUID()
    }

    func toggleSinkPanel() {
        guard settings.sinkExtensionEnabled else {
            showToast("Расширение Синк отключено в настройках")
            return
        }
        _ = sinkExtension.ensureSinkWebViewLoaded()
        isSinkPanelPresented.toggle()
    }

    func openSinkPanel(tab: SinkExtensionController.ExtensionTab = .player) {
        guard settings.sinkExtensionEnabled else {
            showToast("Расширение Синк отключено в настройках")
            return
        }
        _ = sinkExtension.ensureSinkWebViewLoaded()
        sinkExtension.selectedTab = tab
        isSinkPanelPresented = true
    }

    func openSinkWebAppInTab() {
        SinkEmbeddedServer.shared.ensureRunning()
        let url = settings.resolvedSinkBaseURL.appendingPathComponent("app/library")
        tabManager.createTab(url: url, isPrivate: false, select: true)
    }

    func quickImportCurrentTabToSink() {
        guard let url = tabManager.activeTab?.url else {
            openSinkPanel(tab: .importLink)
            return
        }
        openSinkPanel(tab: .importLink)
        Task {
            await sinkExtension.importURL(url.absoluteString)
        }
    }

    func toggleBookmarkForActiveTab() {
        guard let tab = tabManager.activeTab, let url = tab.url else {
            showToast("Откройте страницу, чтобы добавить её в закладки")
            return
        }
        let wasBookmarked = bookmarksStore.isBookmarked(url: url)
        bookmarksStore.toggleBookmark(title: tab.displayTitle, url: url)
        showToast(wasBookmarked ? "Удалено из закладок" : "Добавлено в закладки")
    }

    func handleIncomingURL(_ url: URL) {
        if url.scheme?.lowercased() == "sinkbrowser" {
            if let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
               let target = comps.queryItems?.first(where: { $0.name == "url" })?.value {
                tabManager.navigateActiveTab(to: target)
                return
            }
            if url.host == "sink" {
                openSinkPanel(tab: .player)
                return
            }
        } else if url.scheme == "http" || url.scheme == "https" {
            tabManager.createTab(url: url, isPrivate: false, select: true)
        }
    }

    func clearAllBrowsingData() {
        historyStore.clearAll()
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) {}
        showToast("История, cookies и кэш очищены")
    }

    func showToast(_ message: String) {
        toastTask?.cancel()
        toastMessage = message
        toastTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_600_000_000)
            guard !Task.isCancelled else { return }
            self?.toastMessage = nil
        }
    }
}
