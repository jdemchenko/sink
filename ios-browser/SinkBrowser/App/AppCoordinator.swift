import Combine
import Foundation
import SwiftUI
import UIKit
import WebKit

@MainActor
final class JSAlertRequest: Identifiable {
    let id = UUID()
    let title: String
    let message: String
    let isConfirm: Bool
    private var onAlertDone: (() -> Void)?
    private var onConfirmDone: ((Bool) -> Void)?
    private var isCompleted = false

    init(
        title: String,
        message: String,
        isConfirm: Bool,
        onAlertDone: (() -> Void)?,
        onConfirmDone: ((Bool) -> Void)?
    ) {
        self.title = title
        self.message = message
        self.isConfirm = isConfirm
        self.onAlertDone = onAlertDone
        self.onConfirmDone = onConfirmDone
    }

    /// Guarantees the WebKit JS dialog completion handler is called at most once (and never dropped).
    func complete(confirmed: Bool) {
        guard !isCompleted else { return }
        isCompleted = true
        let alertHandler = onAlertDone
        let confirmHandler = onConfirmDone
        onAlertDone = nil
        onConfirmDone = nil
        if isConfirm {
            confirmHandler?(confirmed)
        } else {
            alertHandler?()
        }
    }
}

@MainActor
final class AppCoordinator: ObservableObject {
    let settings: BrowserSettings
    let embeddedServer: SinkEmbeddedServer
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
    @Published var isOnboardingPresented: Bool = false
    @Published var isTabSwitcherPresented: Bool = false
    @Published var isSinkExtensionPresented: Bool = false
    @Published var isBookmarksHistoryPresented: Bool = false
    @Published var bookmarksHistoryInitialTab: BookmarksHistoryView.SectionTab = .bookmarks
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

    private enum LastMediaSource: Equatable {
        case sink
        case browserTab(ObjectIdentifier)
    }

    private var cancellables: Set<AnyCancellable> = []
    private var toastDismissTask: Task<Void, Never>?
    private var lastActiveMediaSource: LastMediaSource = .sink

    init() {
        // Start embedded on-device loopback server FIRST (http://127.0.0.1:17821) so Sink SPA + API
        // run completely locally without any external cloud backend dependency.
        let embeddedServer = SinkEmbeddedServer.shared
        embeddedServer.ensureRunning()

        // Configure AVAudioSession category ONCE at launch without calling setActive(true),
        // letting WebKit's GPU process own playback activation & Lock Screen Now Playing cleanly.
        AudioSessionManager.shared.configureForWebKitPlaybackOnce()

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
        self.embeddedServer = embeddedServer
        self.mediaEngine = mediaEngine
        self.nowPlayingBridge = nowPlayingBridge
        self.contentBlocker = contentBlocker
        self.webViewFactory = factory
        self.tabManager = tabManager
        self.bookmarksStore = BookmarksStore()
        self.historyStore = HistoryStore()
        self.downloadManager = DownloadManager()
        self.sinkExtension = sinkExtension
        self.isOnboardingPresented = !settings.hasCompletedOnboarding

        tabManager.coordinator = self
        sinkExtension.onOpenExternalURLInTab = { [weak self] url in
            self?.isSinkExtensionPresented = false
            self?.tabManager.createTab(url: url, isPrivate: false, select: true)
        }

        wireObservers()
        // Pre-warm the embedded Sink WebView immediately at launch so React + YouTube IFrame API
        // are already mounted in SinkBackgroundHostView when the user opens Sink on cold start.
        _ = sinkExtension.ensureSinkWebViewLoaded()
        Task { [weak self] in
            guard let self else { return }
            _ = await self.contentBlocker.prepareRuleListIfNeeded()
            self.webViewFactory.applyContentBlockerState(
                settings: self.settings,
                to: self.tabManager.allActiveWebViews,
                scriptTargetWebViews: self.allWebViewsIncludingSink
            )
        }
    }

    private func wireObservers() {
        nowPlayingBridge.onWebViewMediaStateChanged = { [weak self] webView, isPlaying in
            self?.tabManager.updateMediaIndicator(for: webView, isPlaying: isPlaying)
        }

        nowPlayingBridge.onWebViewMediaTelemetry = { [weak self] senderWebView, telemetry in
            guard let self else { return }
            let isSinkOrigin = (senderWebView === self.sinkExtension.sinkWebView)
                || (senderWebView === self.sinkExtension.youtubeAccountWebView)
            if isSinkOrigin {
                if telemetry.isPlaying {
                    self.lastActiveMediaSource = .sink
                }
                return
            }

            let sinkActive = self.sinkExtension.player.isPlaying || self.sinkExtension.isPlayingViaYouTubeAccount
            guard !sinkActive else { return }

            // Browser tabs keep WebKit's own Now Playing; the host only tracks which tab to route
            // remote commands to, so a regular YouTube tab's audio pipeline is never touched.
            if telemetry.isPlaying {
                self.lastActiveMediaSource = .browserTab(ObjectIdentifier(senderWebView))
            }
        }

        // Route Lock Screen / Control Center / AirPods remote commands reliably to Sink (or an
        // actively-playing browser tab), preventing iOS mediaremoted from handing off Next/Prev
        // to another music app (e.g. Yandex Music) while locked or mid-track transition.
        nowPlayingBridge.onRemoteNextTrack = { [weak self] in
            self?.routeRemoteCommand("next")
        }
        nowPlayingBridge.onRemotePreviousTrack = { [weak self] in
            self?.routeRemoteCommand("prev")
        }
        nowPlayingBridge.onRemotePlay = { [weak self] in
            self?.routeRemoteCommand("play")
        }
        nowPlayingBridge.onRemotePause = { [weak self] in
            self?.routeRemoteCommand("pause")
        }
        nowPlayingBridge.onRemoteTogglePlayPause = { [weak self] in
            self?.routeRemoteCommand("toggle")
        }
        nowPlayingBridge.onRemoteSeek = { [weak self] targetSec in
            self?.routeRemoteSeek(to: targetSec)
        }
        nowPlayingBridge.onJSRemoteCommand = { [weak self] command, senderWebView in
            guard let self else { return }
            let isSinkOrigin = (senderWebView === self.sinkExtension.youtubeAccountWebView)
                || (senderWebView === self.sinkExtension.sinkWebView)
            guard isSinkOrigin else { return }
            guard self.nowPlayingBridge.shouldAcceptRemoteCommand(command) else { return }
            self.routeRemoteCommand(command)
        }

        // When a track ends naturally while locked, acquire a transient UIBackgroundTask right away
        // so iOS keeps WebContent alive while loadVideoById buffers the next track (preventing
        // background suspension and mediaremoted handoff back to Yandex Music).
        nowPlayingBridge.onWebViewTrackEnded = { [weak self] senderWebView in
            guard let self else { return }
            let isSinkOrigin = (senderWebView === self.sinkExtension.sinkWebView)
                || (senderWebView === self.sinkExtension.youtubeAccountWebView)
            guard isSinkOrigin || self.isAnyMediaActivelyPlaying else { return }
            if UIApplication.shared.applicationState != .active {
                self.mediaEngine.extendBackgroundGuardForRemoteAction(durationSeconds: 15.0)
            }
            self.nowPlayingBridge.reassertNowPlayingOwnershipForBackground(
                isAnyMediaPlaying: true,
                isSinkQueueActive: self.sinkExtension.hasActiveTrack
            )
        }

        contentBlocker.onAdBlocked = { [weak self] count in
            self?.settings.blockedTrackersCount += count
        }

        // Keep `@Published isOnboardingPresented` synced with nested `BrowserSettings` so
        // `SinkBrowserApp`'s `.fullScreenCover` reacts immediately to onboarding dismiss/reopen.
        settings.$hasCompletedOnboarding
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] completed in
                guard let self else { return }
                let shouldPresent = !completed
                if self.isOnboardingPresented != shouldPresent {
                    self.isOnboardingPresented = shouldPresent
                }
            }
            .store(in: &cancellables)

        // Propagate ONLY media backgrounding / Lock Screen toggles to open WKWebViews.
        // Never observe blanket `settings.objectWillChange`: privacy counters (`blockedTrackersCount`,
        // `httpsUpgradesCount`) update dozens of times per page load and would otherwise thrash
        // WKContentRuleList registration, JS bridges, and MPNowPlayingInfoCenter.
        Publishers.MergeMany([
            settings.$backgroundAudioEnabled.removeDuplicates().dropFirst().map { _ in () }.eraseToAnyPublisher(),
            settings.$spoofVisibilityAllFrames.removeDuplicates().dropFirst().map { _ in () }.eraseToAnyPublisher(),
            settings.$preventWebKitAutoPause.removeDuplicates().dropFirst().map { _ in () }.eraseToAnyPublisher(),
            settings.$protectPictureInPicture.removeDuplicates().dropFirst().map { _ in () }.eraseToAnyPublisher(),
            settings.$lockScreenNowPlayingEnabled.removeDuplicates().dropFirst().map { _ in () }.eraseToAnyPublisher(),
        ])
        .debounce(for: .milliseconds(150), scheduler: RunLoop.main)
        .sink { [weak self] _ in
            guard let self else { return }
            self.mediaEngine.pushSettings(self.settings, to: self.allWebViewsIncludingSink)
            self.sinkExtension.syncNativeNowPlaying(force: true)
        }
        .store(in: &cancellables)

        // Toggle WKContentRuleList and AdBlockerScript only when `trackerBlockingEnabled` actually changes.
        settings.$trackerBlockingEnabled
            .removeDuplicates()
            .dropFirst()
            .debounce(for: .milliseconds(150), scheduler: RunLoop.main)
            .sink { [weak self] _ in
                guard let self else { return }
                self.webViewFactory.applyContentBlockerState(
                    settings: self.settings,
                    to: self.tabManager.allActiveWebViews,
                    scriptTargetWebViews: self.allWebViewsIncludingSink
                )
            }
            .store(in: &cancellables)

        // Hook AVAudioSession interruptions so real calls/Siri/alarms pause auto-resume cleanly
        // and resume automatically when iOS reports `.shouldResume`.
        AudioSessionManager.shared.onInterruptionBegan = { [weak self] in
            guard let self else { return }
            self.mediaEngine.handleAudioInterruptionBegan(webViews: self.allWebViewsIncludingSink)
        }
        AudioSessionManager.shared.onInterruptionEnded = { [weak self] shouldResume in
            guard let self else { return }
            self.mediaEngine.handleAudioInterruptionEnded(
                shouldResume: shouldResume,
                settings: self.settings,
                webViews: self.allWebViewsIncludingSink
            )
            if shouldResume && (self.sinkExtension.player.isPlaying || self.sinkExtension.isPlayingViaYouTubeAccount) {
                self.sinkExtension.syncNativeNowPlaying(force: true)
            }
        }

        // Hook UIKit lifecycle notifications directly (synchronous, ahead of SwiftUI's delayed
        // `scenePhase` updates) so `prepareForBackground` runs before WebKit suspends media on lock.
        let nc = NotificationCenter.default
        nc.publisher(for: UIApplication.willResignActiveNotification)
            .sink { [weak self] _ in
                guard let self else { return }
                let hasActiveMedia = self.isAnyMediaActivelyPlaying
                // Pin Sink metadata onto MPNowPlayingInfoCenter before WebKit GPU detaches so
                // Lock Screen never briefly shows an empty / foreign Now Playing (issue #37).
                if self.sinkExtension.hasActiveTrack {
                    self.sinkExtension.syncNativeNowPlaying(force: true)
                }
                self.nowPlayingBridge.reassertNowPlayingOwnershipForBackground(
                    isAnyMediaPlaying: hasActiveMedia,
                    isSinkQueueActive: self.sinkExtension.hasActiveTrack
                )
                self.mediaEngine.handleWillResignActive(
                    settings: self.settings,
                    webViews: self.allWebViewsIncludingSink,
                    hasActiveMedia: hasActiveMedia
                )
            }
            .store(in: &cancellables)

        nc.publisher(for: UIApplication.didEnterBackgroundNotification)
            .sink { [weak self] _ in
                guard let self else { return }
                let hasActiveMedia = self.isAnyMediaActivelyPlaying
                self.sinkExtension.handleAppDidEnterBackgroundForImport()
                if self.sinkExtension.hasActiveTrack {
                    self.sinkExtension.syncNativeNowPlaying(force: true)
                }
                self.nowPlayingBridge.reassertNowPlayingOwnershipForBackground(
                    isAnyMediaPlaying: hasActiveMedia,
                    isSinkQueueActive: self.sinkExtension.hasActiveTrack
                )
                self.mediaEngine.handleDidEnterBackground(
                    settings: self.settings,
                    webViews: self.allWebViewsIncludingSink,
                    hasActiveMedia: hasActiveMedia
                )
            }
            .store(in: &cancellables)

        nc.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification)
            .sink { [weak self] _ in
                guard let self else { return }
                let hasActiveMedia = self.isAnyMediaActivelyPlaying
                if self.sinkExtension.hasActiveTrack {
                    self.sinkExtension.syncNativeNowPlaying(force: true)
                }
                self.nowPlayingBridge.reassertNowPlayingOwnershipForBackground(
                    isAnyMediaPlaying: hasActiveMedia,
                    isSinkQueueActive: self.sinkExtension.hasActiveTrack
                )
                self.mediaEngine.handleProtectedDataWillLock(
                    settings: self.settings,
                    webViews: self.allWebViewsIncludingSink,
                    hasActiveMedia: hasActiveMedia
                )
            }
            .store(in: &cancellables)

        nc.publisher(for: UIApplication.didBecomeActiveNotification)
            .sink { [weak self] _ in
                guard let self else { return }
                self.mediaEngine.handleDidBecomeActive(
                    settings: self.settings,
                    webViews: self.allWebViewsIncludingSink
                )
                Task { @MainActor [weak self] in
                    await self?.sinkExtension.resumeIncompleteImportIfNeeded()
                }
            }
            .store(in: &cancellables)
    }

    func completeOnboarding() {
        settings.hasCompletedOnboarding = true
        isOnboardingPresented = false
    }

    var allWebViewsIncludingSink: [WKWebView] {
        var views = tabManager.allActiveWebViews
        if let sinkWV = sinkExtension.sinkWebView {
            views.append(sinkWV)
        }
        if let ytAccountWV = sinkExtension.youtubeAccountWebView {
            views.append(ytAccountWV)
        }
        return views
    }

    private var isAnyMediaActivelyPlaying: Bool {
        if sinkExtension.player.isPlaying { return true }
        if nowPlayingBridge.latestMedia?.isPlaying == true { return true }
        return tabManager.regularTabs.contains(where: { $0.isPlayingMedia })
            || tabManager.privateTabs.contains(where: { $0.isPlayingMedia })
    }

    private var activePlayingBrowserTabWebView: WKWebView? {
        if let tab = tabManager.regularTabs.first(where: { $0.isPlayingMedia }), let wv = tab.webView {
            return wv
        }
        if let tab = tabManager.privateTabs.first(where: { $0.isPlayingMedia }), let wv = tab.webView {
            return wv
        }
        return nil
    }

    private func browserTabWebView(for id: ObjectIdentifier) -> WKWebView? {
        tabManager.allActiveWebViews.first(where: { ObjectIdentifier($0) == id })
    }

    private func routeRemoteCommand(_ command: String) {
        if UIApplication.shared.applicationState != .active {
            mediaEngine.extendBackgroundGuardForRemoteAction(durationSeconds: 12.0)
            if command != "pause" {
                AudioSessionManager.shared.ensurePlaybackCategoryActiveForBackground()
            }
        }
        // Issue #38: drop any still-pending lock-transition resume nudges as soon as the user
        // pauses from Lock Screen / Control Center / AirPods.
        if command == "pause" || command == "toggle" {
            mediaEngine.cancelResumeNudgesForUserPause()
        }

        // 1. If Sink is actively playing, always route remote controls to Sink.
        let sinkActive = sinkExtension.player.isPlaying || sinkExtension.isPlayingViaYouTubeAccount
        if sinkActive {
            lastActiveMediaSource = .sink
            dispatchRemoteCommandToSink(command)
            return
        }

        // 2. If a regular browser tab is actively playing media (e.g. YouTube tab), route to it.
        if let browserWV = activePlayingBrowserTabWebView {
            lastActiveMediaSource = .browserTab(ObjectIdentifier(browserWV))
            dispatchRemoteCommand(command, to: browserWV)
            return
        }

        // 3. If paused, honor the most recently active open browser tab if that was what the user was playing.
        if case .browserTab(let tabWebViewID) = lastActiveMediaSource,
           let browserWV = browserTabWebView(for: tabWebViewID) {
            dispatchRemoteCommand(command, to: browserWV)
            return
        }

        // 4. Otherwise, if Sink has an active track or playable library, always route to Sink
        // so Lock Screen Next/Prev never falls through to Yandex Music or another app.
        if sinkExtension.hasActiveTrack || !sinkExtension.library.tracks.isEmpty {
            lastActiveMediaSource = .sink
            dispatchRemoteCommandToSink(command)
            return
        }

        switch command {
        case "next": nowPlayingBridge.sendCommandToActiveWebView("nextTrack()")
        case "prev": nowPlayingBridge.sendCommandToActiveWebView("prevTrack()")
        case "play": nowPlayingBridge.sendCommandToActiveWebView("userPlay()")
        case "pause": nowPlayingBridge.sendCommandToActiveWebView("userPause()")
        case "toggle": nowPlayingBridge.sendCommandToActiveWebView("userTogglePlay()")
        default: break
        }
    }

    private func dispatchRemoteCommandToSink(_ command: String) {
        switch command {
        case "next": sinkExtension.handleRemoteNextTrack()
        case "prev": sinkExtension.handleRemotePrevTrack()
        case "play": sinkExtension.handleRemotePlay()
        case "pause": sinkExtension.handleRemotePause()
        case "toggle": sinkExtension.handleRemoteTogglePlayPause()
        default: break
        }
    }

    private func dispatchRemoteCommand(_ command: String, to browserWV: WKWebView) {
        let call: String
        switch command {
        case "next": call = "nextTrack()"
        case "prev": call = "prevTrack()"
        case "play": call = "userPlay()"
        case "pause": call = "userPause()"
        case "toggle": call = "userTogglePlay()"
        default: return
        }
        let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.\(call);"
        browserWV.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    private func routeRemoteSeek(to seconds: Double) {
        let sinkActive = sinkExtension.player.isPlaying || sinkExtension.isPlayingViaYouTubeAccount
        if !sinkActive, let browserWV = activePlayingBrowserTabWebView {
            let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.userSeek(\(seconds));"
            browserWV.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
            return
        }
        if !sinkActive, case .browserTab(let tabWebViewID) = lastActiveMediaSource,
           let browserWV = browserTabWebView(for: tabWebViewID) {
            let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.userSeek(\(seconds));"
            browserWV.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
            return
        }
        if sinkExtension.hasActiveTrack {
            sinkExtension.handleRemoteSeek(to: seconds)
            return
        }
        nowPlayingBridge.sendCommandToActiveWebView("userSeek(\(seconds))")
    }

    func handleScenePhaseChange(_ phase: ScenePhase) {
        switch phase {
        case .inactive:
            // Snapshot playing elements before iOS transitions to background/lock screen (Brave PR #40830).
            mediaEngine.handleWillResignActive(
                settings: settings,
                webViews: allWebViewsIncludingSink,
                hasActiveMedia: isAnyMediaActivelyPlaying
            )
        case .background:
            // Avoid triggering a GPU WebView snapshot during background transition while audio is playing,
            // as WebKit GPU surface capture right as iOS revokes GPU access can stall audio playback.
            if !isAnyMediaActivelyPlaying {
                tabManager.currentTab.captureSnapshot()
            }
            mediaEngine.handleDidEnterBackground(
                settings: settings,
                webViews: allWebViewsIncludingSink,
                hasActiveMedia: isAnyMediaActivelyPlaying
            )
        case .active:
            // Re-ensure local loopback HTTP listener & embedded Sink WebView are alive after iOS suspension
            // without blocking the main thread on unlock/foreground.
            embeddedServer.ensureRunning { [weak self] in
                Task { @MainActor [weak self] in
                    self?.sinkExtension.ensureEmbeddedWebViewHealthy()
                }
            }
            // Never call AVAudioSession.setActive(true) on unlock — that steals audio focus from WebKit GPU.
            // Instead guard against any spurious WebKit pause during the lock -> unlock transition.
            mediaEngine.handleDidBecomeActive(settings: settings, webViews: allWebViewsIncludingSink)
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

    func openBookmarks() {
        bookmarksHistoryInitialTab = .bookmarks
        isBookmarksHistoryPresented = true
    }

    func openHistory() {
        bookmarksHistoryInitialTab = .history
        isBookmarksHistoryPresented = true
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
                // Re-hydrate embedded Sink SPA from on-device SQLite right after wiping WebKit storage.
                self?.sinkExtension.ensureEmbeddedWebViewHealthy(forceReload: true)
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
        jsAlertRequest?.complete(confirmed: false)
        jsAlertRequest = JSAlertRequest(
            title: title,
            message: message,
            isConfirm: false,
            onAlertDone: completion,
            onConfirmDone: nil
        )
    }

    func presentJSConfirm(title: String, message: String, completion: @escaping (Bool) -> Void) {
        jsAlertRequest?.complete(confirmed: false)
        jsAlertRequest = JSAlertRequest(
            title: title,
            message: message,
            isConfirm: true,
            onAlertDone: nil,
            onConfirmDone: completion
        )
    }

    func resolveJSAlert(confirmed: Bool) {
        let current = jsAlertRequest
        jsAlertRequest = nil
        current?.complete(confirmed: confirmed)
    }
}
