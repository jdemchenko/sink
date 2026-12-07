import Foundation
import UIKit
import WebKit

/// First-class built-in Синк browser extension engine.
/// Owns a persistent background WKWebView strictly locked to the on-device embedded Sink SPA
/// (`http://127.0.0.1:<port>/app/library`) so audio continues seamlessly while browsing other tabs,
/// bridges library/player state into native SwiftUI chrome, and runs import, lyrics, and SQLite
/// storage 100% in-process without any external Cursor/Grok cloud server.
@MainActor
final class SinkExtensionController: NSObject, ObservableObject, WKScriptMessageHandler {
    enum ExtensionTab: String, CaseIterable, Identifiable {
        case player = "Плеер"
        case library = "Медиатека"
        case importLink = "Импорт"

        var id: String { rawValue }
        var icon: String {
            switch self {
            case .player: return "waveform.circle.fill"
            case .library: return "music.note.list"
            case .importLink: return "link.badge.plus"
            }
        }
    }

    @Published var selectedTab: ExtensionTab = .player
    @Published var library: SinkLibraryState = SinkLibraryState()
    @Published var player: SinkPlayerState = SinkPlayerState()
    @Published var activeImportJob: SinkImportJob?
    @Published var isImporting: Bool = false
    @Published var importError: String?
    @Published var isLoaded: Bool = false
    @Published var isAppReady: Bool = false
    @Published var connectionStatus: String = "Встроенный Синк готов"
    @Published private(set) var sinkWebView: WKWebView?
    @Published var isYouTubeSignedIn: Bool = false
    @Published var isYouTubeSignInPresented: Bool = false
    @Published var isPlayingViaYouTubeAccount: Bool = false
    @Published private(set) var youtubeAccountWebView: WKWebView?

    var onOpenExternalURLInTab: ((URL) -> Void)?

    private let factory: BrowserWebViewFactory
    private let settings: BrowserSettings
    private let nowPlayingBridge: NowPlayingBridge
    private let bridgeScriptSource: String
    private var sinkWebViewDelegate: SinkWebViewDelegate?
    private var youtubeAccountWebViewDelegate: YouTubeAccountWebViewDelegate?
    private var isWebViewPageReady: Bool = false
    private var pendingJSCommands: [String] = []
    private var optimisticPlayerGuardUntil: Date = .distantPast
    private var optimisticExpectedTrackId: String?
    private var fallbackFlushTask: Task<Void, Never>?
    private var navigationRetryCount: Int = 0
    private var lastSyncedLibrarySignature: String = ""
    private var lastPersistedPlayerStructuralKey: String = ""
    private var lastPersistedPlayerAt: Date = .distantPast
    private var importRunnerTask: Task<Void, Never>?
    private var importBackgroundTaskID: UIBackgroundTaskIdentifier = .invalid
    private var isImportPausedForBackgroundExpiry: Bool = false
    private var pendingResumeImportJobId: String?
    private var accountPlaybackPollTask: Task<Void, Never>?
    private var accountPlaybackTrackId: String?
    private var accountPlaybackVideoId: String?
    private var accountPlaybackDidStart: Bool = false

    private static let cachedPlayerStateKey = "sink.native.lastPlayerSnapshot.v1"
    private static let iso8601Formatter = ISO8601DateFormatter()

    var currentTrack: SinkTrack? {
        guard let id = player.currentTrackId else { return nil }
        return library.tracks[id]
    }

    var queuedTracks: [SinkTrack] {
        player.queue.compactMap { library.tracks[$0] }
    }

    var hasActiveTrack: Bool {
        currentTrack != nil
    }

    private var initialAppURL: URL {
        SinkEmbeddedServer.shared.baseURL.appendingPathComponent("app/library")
    }

    init(
        factory: BrowserWebViewFactory,
        settings: BrowserSettings,
        nowPlayingBridge: NowPlayingBridge
    ) {
        self.factory = factory
        self.settings = settings
        self.nowPlayingBridge = nowPlayingBridge
        self.bridgeScriptSource = Self.loadBridgeScript()
        super.init()
        restoreCachedPlayerSnapshot()
        hydrateLibraryFromEmbeddedStore()
        refreshYouTubeAuthStatus()
    }

    private func restoreCachedPlayerSnapshot() {
        guard let data = UserDefaults.standard.data(forKey: Self.cachedPlayerStateKey),
              var decoded = try? JSONDecoder().decode(SinkPlayerState.self, from: data)
        else { return }
        decoded.isPlaying = false
        decoded.shuffle = false
        decoded.embedError = nil
        player = decoded
    }

    private func persistCachedPlayerSnapshot(_ state: SinkPlayerState, force: Bool = false) {
        let structuralKey = "\(state.currentTrackId ?? "")|\(state.queue.count)|\(state.orderedQueue.count)|\(state.repeatEnabled)"
        let now = Date()
        if !force,
           structuralKey == lastPersistedPlayerStructuralKey,
           now.timeIntervalSince(lastPersistedPlayerAt) < 10.0 {
            return
        }
        lastPersistedPlayerStructuralKey = structuralKey
        lastPersistedPlayerAt = now

        var snapshot = state
        snapshot.isPlaying = false
        snapshot.shuffle = false
        snapshot.embedError = nil
        if let encoded = try? JSONEncoder().encode(snapshot) {
            UserDefaults.standard.set(encoded, forKey: Self.cachedPlayerStateKey)
        }
    }

    private static func librarySignature(for lib: SinkLibraryState) -> String {
        var matchedCount = 0
        for track in lib.tracks.values where !(track.youtubeId ?? "").isEmpty {
            matchedCount += 1
        }
        let playlistSummary = lib.playlists
            .map { "\($0.id):\($0.name):\($0.trackIds.count)" }
            .joined(separator: ",")
        return "\(lib.playlists.count):\(lib.tracks.count):\(matchedCount):\(playlistSummary)"
    }

    private func hydrateLibraryFromEmbeddedStore() {
        Task { @MainActor [weak self] in
            guard let self else { return }
            let data = await SinkSQLiteStore.shared.loadLibraryData()
            if let stored = try? JSONDecoder().decode(SinkLibraryState.self, from: data),
               (!stored.playlists.isEmpty || !stored.tracks.isEmpty) {
                if self.library.playlists.isEmpty && self.library.tracks.isEmpty {
                    self.library = stored
                }
                // Drop stale cached trackId if that track no longer exists in SQLite
                if let cid = self.player.currentTrackId, stored.tracks[cid] == nil {
                    self.player.currentTrackId = nil
                    self.player.queue = []
                    self.player.orderedQueue = []
                }
                if self.isAppReady {
                    self.syncCurrentLibraryIfNeeded()
                }
            }
            await self.resumeIncompleteImportIfNeeded()
        }
    }

    func ensureSinkWebViewLoaded() -> WKWebView {
        if let sinkWebView {
            let expectedPort = Int(SinkEmbeddedServer.shared.port)
            if SinkEmbeddedServer.shared.isRunning,
               let currentURL = sinkWebView.url,
               let host = currentURL.host?.lowercased(),
               (host == "127.0.0.1" || host == "localhost"),
               currentURL.port == expectedPort {
                return sinkWebView
            }
            if SinkEmbeddedServer.shared.isRunning, sinkWebView.url == nil && sinkWebView.isLoading {
                return sinkWebView
            }
            // Existing WebView drifted to a dead port, non-loopback URL, or server is restarting.
            loadEmbeddedSPAWhenServerReady(in: sinkWebView)
            return sinkWebView
        }

        let wv = factory.makeSinkExtensionWebView(
            settings: settings,
            sinkMessageHandler: self,
            sinkBridgeScriptSource: bridgeScriptSource
        )
        let delegate = SinkWebViewDelegate(controller: self)
        self.sinkWebViewDelegate = delegate
        wv.navigationDelegate = delegate
        wv.uiDelegate = delegate

        self.isWebViewPageReady = false
        self.isAppReady = false
        self.navigationRetryCount = 0
        self.lastSyncedLibrarySignature = ""
        self.fallbackFlushTask?.cancel()
        self.sinkWebView = wv
        loadEmbeddedSPAWhenServerReady(in: wv)
        return wv
    }

    private func loadEmbeddedSPAWhenServerReady(in webView: WKWebView) {
        let performLoad: @MainActor () -> Void = { [weak self, weak webView] in
            guard let self, let webView, self.sinkWebView === webView else { return }
            let expectedPort = Int(SinkEmbeddedServer.shared.port)
            if let currentURL = webView.url,
               Self.isLoopbackHost(currentURL.host),
               currentURL.port == expectedPort,
               (self.isAppReady || webView.isLoading) {
                self.connectionStatus = "Встроенный Синк (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
                return
            }
            self.isWebViewPageReady = false
            self.isAppReady = false
            self.lastSyncedLibrarySignature = ""
            self.fallbackFlushTask?.cancel()
            webView.load(URLRequest(url: self.initialAppURL))
            self.connectionStatus = "Встроенный Синк (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
        }

        if SinkEmbeddedServer.shared.isRunning {
            performLoad()
        } else {
            connectionStatus = "Запуск встроенного Синка…"
            SinkEmbeddedServer.shared.ensureRunning {
                Task { @MainActor in
                    performLoad()
                }
            }
        }
    }

    /// Verifies that the local loopback server is running and the embedded Sink WebView is still
    /// pointed at the active port (e.g. after returning from background or clearing website data).
    func ensureEmbeddedWebViewHealthy(forceReload: Bool = false) {
        SinkEmbeddedServer.shared.ensureRunning { [weak self] in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if forceReload {
                    self.reloadSinkWebView()
                    return
                }
                guard let wv = self.sinkWebView else {
                    _ = self.ensureSinkWebViewLoaded()
                    return
                }
                let expectedPort = Int(SinkEmbeddedServer.shared.port)
                let urlMatches = wv.url?.port == expectedPort
                    && Self.isLoopbackHost(wv.url?.host)
                if !urlMatches || (!self.isAppReady && !wv.isLoading) {
                    self.reloadSinkWebView()
                }
            }
        }
    }

    func reloadSinkWebView() {
        isWebViewPageReady = false
        isAppReady = false
        navigationRetryCount = 0
        lastSyncedLibrarySignature = ""
        fallbackFlushTask?.cancel()
        if let wv = sinkWebView {
            SinkEmbeddedServer.shared.ensureRunning { [weak self, weak wv] in
                Task { @MainActor [weak self, weak wv] in
                    guard let self, let wv, self.sinkWebView === wv else { return }
                    wv.load(URLRequest(url: self.initialAppURL))
                    self.connectionStatus = "Встроенный Синк (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
                }
            }
        } else {
            _ = ensureSinkWebViewLoaded()
        }
    }

    fileprivate func markWebViewNavigationFinished() {
        isWebViewPageReady = true
        navigationRetryCount = 0
        if isAppReady {
            flushPendingCommands()
            return
        }
        // Wait for `sinkAppReady` from React so queued cold-start commands run directly against
        // `window.__sinkApp`. Keep a 2.5s safety fallback if the event was missed.
        fallbackFlushTask?.cancel()
        fallbackFlushTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            guard let self, !Task.isCancelled, !self.isAppReady else { return }
            self.flushPendingCommands(allowBeforeAppReady: true)
        }
    }

    fileprivate func handleWebViewNavigationFailure(error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        guard navigationRetryCount < 3 else {
            connectionStatus = "Ошибка локального сервера — нажмите «Обновить Синк»"
            return
        }
        navigationRetryCount += 1
        let attempt = navigationRetryCount
        connectionStatus = "Перезапуск встроенного Синка…"
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(attempt) * 350_000_000)
            guard let self else { return }
            await SinkEmbeddedServer.shared.ensureRunningAsync()
            self.isWebViewPageReady = false
            self.isAppReady = false
            self.lastSyncedLibrarySignature = ""
            self.sinkWebView?.load(URLRequest(url: self.initialAppURL))
        }
    }

    private func flushPendingCommands(allowBeforeAppReady: Bool = false) {
        guard (isAppReady || (allowBeforeAppReady && isWebViewPageReady)),
              let wv = sinkWebView,
              !pendingJSCommands.isEmpty
        else { return }
        let commands = pendingJSCommands
        pendingJSCommands.removeAll()
        for js in commands {
            wv.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
        }
    }

    // MARK: - Playback Controls (Native Chrome → Embedded Sink SPA)

    func firstPlayableTrackAndPlaylist() -> (SinkTrack, SinkPlaylist?)? {
        for playlist in library.playlists {
            if let track = library.tracks(for: playlist).first(where: { $0.isPlayable }) {
                return (track, playlist)
            }
        }
        if let anyTrack = library.tracks.values.first(where: { $0.isPlayable }) {
            return (anyTrack, nil)
        }
        return nil
    }

    func togglePlay() {
        if isPlayingViaYouTubeAccount, currentTrack != nil {
            let targetPlaying = !player.isPlaying
            player.isPlaying = targetPlaying
            player.embedError = nil
            controlYouTubeAccountWebView(play: targetPlaying)
            syncNativeNowPlaying(force: true)
            return
        }
        if let cur = currentTrack, cur.isPlayable {
            let targetPlaying = !player.isPlaying
            player.isPlaying = targetPlaying
            player.embedError = nil
            optimisticExpectedTrackId = cur.id
            optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.2 : 4.5)
            syncNativeNowPlaying(force: true)
            syncCurrentLibraryIfNeeded()
            if targetPlaying {
                // On cold start, always send playTrackById(cur.id, queue, cur) rather than bare play()
                // so the SPA plays even if its localStorage was cleared or hasn't hydrated player state yet.
                let queue = player.orderedQueue.isEmpty ? (player.queue.isEmpty ? [cur.id] : player.queue) : player.orderedQueue
                sendPlayTrackCommand(track: cur, queue: queue)
            } else {
                // Sticky-mark media-guard pause in the same JS turn as SPA pause (issue #38).
                evalSinkUserPause()
            }
            return
        }
        if let (firstTrack, firstPlaylist) = firstPlayableTrackAndPlaylist() {
            playTrack(firstTrack, in: firstPlaylist)
        }
    }

    func play() {
        if isPlayingViaYouTubeAccount {
            player.isPlaying = true
            player.embedError = nil
            controlYouTubeAccountWebView(play: true)
            syncNativeNowPlaying(force: true)
            return
        }
        if let cur = currentTrack, cur.isPlayable {
            player.isPlaying = true
            player.embedError = nil
            optimisticExpectedTrackId = cur.id
            optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.2 : 4.5)
            syncNativeNowPlaying(force: true)
            syncCurrentLibraryIfNeeded()
            let queue = player.orderedQueue.isEmpty ? (player.queue.isEmpty ? [cur.id] : player.queue) : player.orderedQueue
            sendPlayTrackCommand(track: cur, queue: queue)
            return
        }
        if let (firstTrack, firstPlaylist) = firstPlayableTrackAndPlaylist() {
            playTrack(firstTrack, in: firstPlaylist)
        }
    }

    func pause() {
        if isPlayingViaYouTubeAccount {
            player.isPlaying = false
            controlYouTubeAccountWebView(play: false)
            syncNativeNowPlaying(force: true)
            return
        }
        // Issue #38: sticky-mark user pause in MediaBackgroundingScript (all frames, including
        // the YouTube iframe) in the same JS turn as SPA pauseVideo(). YouTube often pauses via
        // C++ without calling HTMLMediaElement.prototype.pause, so without this mark the
        // lock-screen anti-auto-pause guard resumes playback ~1s later.
        player.isPlaying = false
        optimisticPlayerGuardUntil = Date().addingTimeInterval(1.2)
        syncNativeNowPlaying(force: true)
        evalSinkUserPause()
    }

    /// Marks sticky Lock Screen / UI user-pause then pauses Sink SPA in one JS evaluation
    /// (broadcasts to YouTube iframes via MediaBackgroundingScript).
    private func evalSinkUserPause() {
        evalSink(
            """
            window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.markUserPause && window.__sinkBrowserMediaGuard.markUserPause();
            window.__sinkExtension && window.__sinkExtension.pause();
            """
        )
        // Also mark the signed-in account WebView if it is the active audio host.
        if let yt = youtubeAccountWebView {
            let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.markUserPause && window.__sinkBrowserMediaGuard.markUserPause();"
            yt.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
        }
    }

    func stopAndClearActiveTrack() {
        stopYouTubeAccountPlayback()
        player.isPlaying = false
        player.currentTrackId = nil
        player.positionSec = 0
        player.embedError = nil
        optimisticExpectedTrackId = nil
        optimisticPlayerGuardUntil = Date().addingTimeInterval(1.2)
        persistCachedPlayerSnapshot(player)
        nowPlayingBridge.clearNowPlaying()
        evalSinkUserPause()
    }

    /// Publishes current Sink track metadata & playback state to `MPNowPlayingInfoCenter` so iOS
    /// Lock Screen / AirPods stay anchored to Sink (metadata + remote commands only, no silent PCM).
    func syncNativeNowPlaying(force: Bool = false) {
        guard let track = currentTrack else { return }
        nowPlayingBridge.updateSinkNowPlaying(
            title: track.title,
            artist: track.artist,
            album: "Синк",
            artworkURL: track.effectiveArtworkURL,
            isPlaying: player.isPlaying,
            currentTime: player.positionSec,
            duration: track.durationSec,
            enabled: settings.lockScreenNowPlayingEnabled,
            force: force
        )
    }

    private func markJSRemoteCommandHandled(_ action: String) {
        let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.markRemoteCommandHandled && window.__sinkBrowserMediaGuard.markRemoteCommandHandled('\(action)');"
        sinkWebView?.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
        youtubeAccountWebView?.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    func handleRemoteNextTrack() {
        markJSRemoteCommandHandled("next")
        nextTrack()
    }

    func handleRemotePrevTrack() {
        markJSRemoteCommandHandled("prev")
        prevTrack()
    }

    func handleRemotePlay() {
        markJSRemoteCommandHandled("play")
        play()
    }

    func handleRemotePause() {
        markJSRemoteCommandHandled("pause")
        pause()
    }

    func handleRemoteTogglePlayPause() {
        if player.isPlaying {
            handleRemotePause()
        } else {
            handleRemotePlay()
        }
    }

    func handleRemoteSeek(to seconds: Double) {
        seek(to: seconds)
    }

    private func dedupePlayableIds(_ ids: [String]) -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        for id in ids {
            guard !seen.contains(id), library.tracks[id]?.isPlayable == true else { continue }
            seen.insert(id)
            result.append(id)
        }
        return result
    }

    private func resolvedPlayableQueue(for currentId: String?) -> (queue: [String], recovered: Bool) {
        let fromQueue = dedupePlayableIds(player.queue)
        let hasCurrent = currentId == nil || fromQueue.contains(currentId!)
        if fromQueue.count >= 2 && hasCurrent {
            return (fromQueue, fromQueue.count != player.queue.count)
        }

        if let containingPlaylist = currentId.flatMap({ cur in
            library.playlists.first(where: { $0.trackIds.contains(cur) })
        }) ?? library.playlists.first(where: { pl in
            pl.trackIds.contains(where: { library.tracks[$0]?.isPlayable == true })
        }) {
            let fromPlaylist = dedupePlayableIds(containingPlaylist.trackIds)
            if fromPlaylist.count >= 2 {
                return (fromPlaylist, true)
            }
        }

        let allFromPlaylists = dedupePlayableIds(library.playlists.flatMap(\.trackIds))
        if allFromPlaylists.count >= 2 {
            return (allFromPlaylists, true)
        }

        let allPlayable = dedupePlayableIds(Array(library.tracks.keys))
        if allPlayable.count > fromQueue.count {
            return (allPlayable, true)
        }

        return (fromQueue, fromQueue.count != player.queue.count)
    }

    func nextTrack() {
        stopYouTubeAccountPlayback()
        let resolved = resolvedPlayableQueue(for: player.currentTrackId)
        var expectedNextId: String?
        if !resolved.queue.isEmpty {
            let idx = player.currentTrackId.flatMap { resolved.queue.firstIndex(of: $0) }
            let nextId: String?
            if let idx, idx + 1 < resolved.queue.count {
                nextId = resolved.queue[idx + 1]
            } else if idx == nil {
                nextId = resolved.queue.first
            } else if player.repeatEnabled || resolved.queue.count > 1 {
                nextId = resolved.queue.first
            } else {
                nextId = nil
            }
            if let nextId {
                expectedNextId = nextId
                if resolved.recovered {
                    player.queue = resolved.queue
                    if player.orderedQueue.count < resolved.queue.count {
                        player.orderedQueue = resolved.queue
                    }
                }
                player.currentTrackId = nextId
                player.positionSec = 0
                player.isPlaying = true
                player.embedError = nil
                optimisticExpectedTrackId = nextId
                optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.5 : 4.5)
                persistCachedPlayerSnapshot(player)
                syncNativeNowPlaying(force: true)
                nowPlayingBridge.scheduleOwnershipReasserts(delaysMs: [350, 1200, 2500])
            }
        }
        syncCurrentLibraryIfNeeded()
        if let expectedNextId {
            let arg = Self.encodeJSArray([expectedNextId])
            evalSink("window.__sinkExtension && window.__sinkExtension.nextTrack(\(arg)[0]);")
        } else {
            evalSink("window.__sinkExtension && window.__sinkExtension.nextTrack();")
        }
    }

    func prevTrack() {
        stopYouTubeAccountPlayback()
        let resolved = resolvedPlayableQueue(for: player.currentTrackId)
        var expectedPrevId: String?
        if !resolved.queue.isEmpty {
            let idx = player.currentTrackId.flatMap { resolved.queue.firstIndex(of: $0) }
            let prevId: String
            if let idx, idx > 0 {
                prevId = resolved.queue[idx - 1]
            } else if player.repeatEnabled && resolved.queue.count > 1 {
                prevId = resolved.queue.last ?? resolved.queue[0]
            } else {
                prevId = resolved.queue[0]
            }
            expectedPrevId = prevId
            if resolved.recovered {
                player.queue = resolved.queue
                if player.orderedQueue.count < resolved.queue.count {
                    player.orderedQueue = resolved.queue
                }
            }
            player.currentTrackId = prevId
            player.positionSec = 0
            player.isPlaying = true
            player.embedError = nil
            optimisticExpectedTrackId = prevId
            optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.5 : 4.5)
            persistCachedPlayerSnapshot(player)
            syncNativeNowPlaying(force: true)
            nowPlayingBridge.scheduleOwnershipReasserts(delaysMs: [350, 1200, 2500])
        }
        syncCurrentLibraryIfNeeded()
        if let expectedPrevId {
            let arg = Self.encodeJSArray([expectedPrevId])
            evalSink("window.__sinkExtension && window.__sinkExtension.prevTrack(\(arg)[0]);")
        } else {
            evalSink("window.__sinkExtension && window.__sinkExtension.prevTrack();")
        }
    }

    func toggleShuffle() {
        player.shuffle.toggle()
        evalSink("window.__sinkExtension && window.__sinkExtension.toggleShuffle();")
    }

    func toggleRepeat() {
        player.repeatEnabled.toggle()
        evalSink("window.__sinkExtension && window.__sinkExtension.toggleRepeat();")
    }

    func clearEmbedError() {
        player.embedError = nil
        evalSink("window.__sinkExtension && window.__sinkExtension.clearEmbedError();")
    }

    func retryCurrentTrack() {
        guard let track = currentTrack else { return }
        if isYouTubeSignedIn, let vid = track.youtubeId, !vid.isEmpty,
           (isPlayingViaYouTubeAccount || (player.embedError?.contains("18+") == true)) {
            startSignedInYouTubePlayback(trackId: track.id, videoId: vid)
            return
        }
        stopYouTubeAccountPlayback()
        clearEmbedError()
        player.isPlaying = true
        optimisticExpectedTrackId = track.id
        optimisticPlayerGuardUntil = Date().addingTimeInterval(3.0)
        syncCurrentLibraryIfNeeded()
        let queueIds = player.orderedQueue.isEmpty ? player.queue : player.orderedQueue
        sendPlayTrackCommand(track: track, queue: queueIds.isEmpty ? [track.id] : queueIds)
    }

    func seek(to seconds: Double) {
        let clamped = max(0, seconds)
        player.positionSec = clamped
        syncNativeNowPlaying(force: true)
        if isPlayingViaYouTubeAccount {
            seekYouTubeAccountWebView(to: clamped)
            return
        }
        evalSink("window.__sinkExtension && window.__sinkExtension.seekTo(\(clamped));")
    }

    func playTrack(_ track: SinkTrack, in playlist: SinkPlaylist? = nil) {
        let resolvedPlaylist = playlist ?? library.playlists.first(where: { $0.trackIds.contains(track.id) })
        let rawQueue = resolvedPlaylist?.trackIds ?? [track.id]
        playTrack(track, queueIds: rawQueue)
    }

    /// Plays `track` with an explicit track list (such as the full "Все треки" library view)
    /// as the active playback queue.
    func playTrack(_ track: SinkTrack, inTracks customTracks: [SinkTrack]) {
        playTrack(track, queueIds: customTracks.map(\.id))
    }

    func shuffleTracks(_ customTracks: [SinkTrack]) {
        let playableIds = dedupePlayableIds(customTracks.map(\.id))
        guard !playableIds.isEmpty else { return }
        startShuffledQueue(orderedPlayableIds: playableIds)
    }

    private func startShuffledQueue(orderedPlayableIds: [String]) {
        stopYouTubeAccountPlayback()
        guard !orderedPlayableIds.isEmpty else { return }
        var shuffledIds = orderedPlayableIds.shuffled()
        // If there are multiple tracks and we happened to land on the exact track already playing,
        // swap to a different track so tapping "Перемешать" always visibly starts a fresh pick.
        if shuffledIds.count > 1,
           let currentId = player.currentTrackId,
           shuffledIds.first == currentId {
            shuffledIds.swapAt(0, 1)
        }
        guard let firstId = shuffledIds.first, let firstTrack = library.tracks[firstId] else { return }
        player.shuffle = true
        player.orderedQueue = orderedPlayableIds
        player.queue = shuffledIds
        player.currentTrackId = firstId
        player.positionSec = 0
        player.isPlaying = firstTrack.isPlayable
        player.embedError = firstTrack.isPlayable ? nil : "Для этого трека нет видео на YouTube"
        optimisticExpectedTrackId = firstId
        optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.5 : 4.5)
        persistCachedPlayerSnapshot(player)
        syncNativeNowPlaying(force: true)

        syncCurrentLibraryIfNeeded()
        sendPlayShuffledQueueCommand(
            track: firstTrack,
            shuffledQueue: shuffledIds,
            orderedQueue: orderedPlayableIds
        )
    }

    private func playTrack(_ track: SinkTrack, queueIds rawQueue: [String]) {
        stopYouTubeAccountPlayback()
        let playableQueue = dedupePlayableIds(rawQueue)
        let queue: [String]
        if playableQueue.isEmpty {
            queue = [track.id]
        } else if playableQueue.contains(track.id) {
            queue = playableQueue
        } else {
            queue = [track.id] + playableQueue
        }
        player.currentTrackId = track.id
        if !player.shuffle {
            player.queue = queue
        } else if !player.queue.contains(track.id) {
            player.queue = [track.id] + queue.filter { $0 != track.id }
        }
        player.orderedQueue = queue
        player.positionSec = 0
        player.isPlaying = track.isPlayable
        player.embedError = track.isPlayable ? nil : "Для этого трека нет видео на YouTube"
        optimisticExpectedTrackId = track.id
        optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.5 : 4.5)
        persistCachedPlayerSnapshot(player)
        syncNativeNowPlaying(force: true)

        syncCurrentLibraryIfNeeded()
        sendPlayTrackCommand(track: track, queue: queue)
    }

    func playTrackFromQueue(_ track: SinkTrack) {
        stopYouTubeAccountPlayback()
        guard track.isPlayable else { return }
        let ordered = player.orderedQueue.isEmpty ? player.queue : player.orderedQueue
        let queueIds = ordered.isEmpty ? [track.id] : ordered
        player.currentTrackId = track.id
        player.positionSec = 0
        player.isPlaying = true
        player.embedError = nil
        optimisticExpectedTrackId = track.id
        optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.5 : 4.5)
        persistCachedPlayerSnapshot(player)
        syncNativeNowPlaying(force: true)

        syncCurrentLibraryIfNeeded()
        sendPlayTrackCommand(track: track, queue: queueIds)
    }

    func shufflePlaylist(_ playlist: SinkPlaylist) {
        let playableIds = dedupePlayableIds(playlist.trackIds)
        if !playableIds.isEmpty {
            startShuffledQueue(orderedPlayableIds: playableIds)
            return
        }
        // Fallback if playlist tracks haven't hydrated in Swift yet
        player.shuffle = true
        player.embedError = nil
        optimisticExpectedTrackId = nil
        optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.5 : 4.5)
        syncCurrentLibraryIfNeeded()
        let args = Self.encodeJSArray([playlist.id])
        evalSink("window.__sinkExtension && window.__sinkExtension.shufflePlaylist(\(args)[0], true);")
    }

    private func sendPlayShuffledQueueCommand(
        track: SinkTrack,
        shuffledQueue: [String],
        orderedQueue: [String]
    ) {
        let trackJSON: String
        if let data = try? JSONEncoder().encode(track),
           let str = String(data: data, encoding: .utf8) {
            trackJSON = str
        } else {
            trackJSON = "null"
        }
        let args = Self.encodeJSValue([track.id, shuffledQueue, orderedQueue])
        evalSink("window.__sinkExtension && window.__sinkExtension.playShuffledQueue(\(args)[0], \(args)[1], \(args)[2], \(trackJSON));")
    }

    private func sendPlayTrackCommand(track: SinkTrack, queue: [String]) {
        let trackJSON: String
        if let data = try? JSONEncoder().encode(track),
           let str = String(data: data, encoding: .utf8) {
            trackJSON = str
        } else {
            trackJSON = "null"
        }
        let args = Self.encodeJSValue([track.id, queue])
        evalSink("window.__sinkExtension && window.__sinkExtension.playTrackById(\(args)[0], \(args)[1], \(trackJSON));")
    }

    private func syncCurrentLibraryIfNeeded() {
        guard !library.tracks.isEmpty else { return }
        let sig = Self.librarySignature(for: library)
        guard !isAppReady || sig != lastSyncedLibrarySignature else { return }
        guard let encoded = try? JSONEncoder().encode(library),
              let jsonString = String(data: encoded, encoding: .utf8)
        else { return }
        lastSyncedLibrarySignature = sig
        let escaped = Self.encodeJSArray([jsonString])
        evalSink("window.__sinkExtension && window.__sinkExtension.syncLibraryJSON(\(escaped)[0]);")
    }

    func loadDemoPlaylist() {
        evalSink("window.__sinkExtension && window.__sinkExtension.loadDemoLibrary();")
    }

    // MARK: - Progressive URL Import (100% in-process, background-resilient)

    func importURL(_ urlString: String, customPlaylistName: String = "") async {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            importError = "Вставьте ссылку Spotify, Яндекс Музыки или YouTube."
            return
        }
        guard !isImporting else { return }

        isImporting = true
        importError = nil
        activeImportJob = nil
        isImportPausedForBackgroundExpiry = false
        pendingResumeImportJobId = nil
        beginImportBackgroundTaskIfNeeded()

        SinkEmbeddedServer.shared.ensureRunning()
        _ = ensureSinkWebViewLoaded()

        // Detach import execution from any transient SwiftUI view task so dismissing the sheet
        // or minimizing/backgrounding the app never cancels the import pipeline.
        let runner = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let publicJob = try await SinkImportEngine.shared.startImport(
                    url: trimmed,
                    playlistName: customPlaylistName
                )
                let job = SinkImportJob(from: publicJob)
                self.activeImportJob = job
                self.mergeImportJobIntoLocalLibrary(job)
                await self.persistLibraryToEmbeddedStoreAndSPA()

                if job.status == "queued" || job.status == "running" {
                    await self.runImportStepLoop(initialJob: job)
                } else {
                    if job.status == "failed" {
                        self.importError = job.error ?? "Не удалось завершить импорт"
                    }
                    self.isImporting = false
                    self.endImportBackgroundTask()
                }
            } catch {
                self.importError = error.localizedDescription
                self.isImporting = false
                self.endImportBackgroundTask()
            }
        }
        importRunnerTask = runner
        await runner.value
    }

    /// Ensures an active import keeps a valid iOS background execution assertion when the app
    /// is minimized or backgrounded.
    func handleAppDidEnterBackgroundForImport() {
        guard isImporting || pendingResumeImportJobId != nil else { return }
        beginImportBackgroundTaskIfNeeded()
    }

    /// Resumes any interrupted or background-paused import job immediately upon returning to
    /// foreground or relaunching the app, and flushes library updates to the embedded SPA.
    func resumeIncompleteImportIfNeeded() async {
        isImportPausedForBackgroundExpiry = false
        if isImporting && importRunnerTask != nil {
            // Runner is still actively executing (e.g. kept alive by audio or background task);
            // just refresh the SPA with any tracks imported while backgrounded.
            await persistLibraryToEmbeddedStoreAndSPA(forceWebViewSync: true)
            return
        }

        let targetJob: SinkPublicImportJob?
        if let jobId = pendingResumeImportJobId {
            targetJob = await SinkImportEngine.shared.getJob(id: jobId)
        } else {
            targetJob = await SinkImportEngine.shared.latestIncompleteJob()
        }

        guard let publicJob = targetJob,
              publicJob.status == "running" || publicJob.status == "queued"
        else {
            pendingResumeImportJobId = nil
            return
        }

        pendingResumeImportJobId = nil
        isImporting = true
        importError = nil
        let initial = SinkImportJob(from: publicJob)
        activeImportJob = initial
        mergeImportJobIntoLocalLibrary(initial)
        await persistLibraryToEmbeddedStoreAndSPA(forceWebViewSync: true)
        beginImportBackgroundTaskIfNeeded()

        let runner = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.runImportStepLoop(initialJob: initial)
        }
        importRunnerTask = runner
    }

    private func runImportStepLoop(initialJob: SinkImportJob) async {
        var job = initialJob
        var consecutiveTransientFailures = 0

        while job.status == "queued" || job.status == "running" {
            if isImportPausedForBackgroundExpiry {
                // iOS signaled imminent background suspension: preserve status="running" in SQLite
                // and auto-resume from this exact cursor as soon as the app wakes or foregrounds.
                pendingResumeImportJobId = job.id
                importRunnerTask = nil
                isImporting = false
                endImportBackgroundTask()
                return
            }

            try? await Task.sleep(nanoseconds: 120_000_000)

            do {
                let stepped = try await SinkImportEngine.shared.stepImport(jobId: job.id)
                consecutiveTransientFailures = 0
                job = SinkImportJob(from: stepped)
                activeImportJob = job
                mergeImportJobIntoLocalLibrary(job)
                await persistLibraryToEmbeddedStoreAndSPA()
            } catch {
                consecutiveTransientFailures += 1
                let isBackground = UIApplication.shared.applicationState == .background
                if isBackground || consecutiveTransientFailures <= 3 {
                    // Network sockets can drop briefly during app background transitions — wait and retry,
                    // or park for automatic resume if background execution budget expires.
                    if isBackground && consecutiveTransientFailures >= 3 {
                        pendingResumeImportJobId = job.id
                        importRunnerTask = nil
                        isImporting = false
                        endImportBackgroundTask()
                        return
                    }
                    let backoffNs = UInt64(min(consecutiveTransientFailures, 3)) * 500_000_000
                    try? await Task.sleep(nanoseconds: backoffNs)
                    continue
                }
                importError = error.localizedDescription
                break
            }
        }

        if job.status == "failed" {
            importError = job.error ?? "Не удалось завершить импорт"
        }
        pendingResumeImportJobId = nil
        importRunnerTask = nil
        isImporting = false
        await persistLibraryToEmbeddedStoreAndSPA(forceWebViewSync: true)
        endImportBackgroundTask()
    }

    private func beginImportBackgroundTaskIfNeeded() {
        guard importBackgroundTaskID == .invalid else { return }
        importBackgroundTaskID = UIApplication.shared.beginBackgroundTask(withName: "SinkURLImport") { [weak self] in
            Task { @MainActor [weak self] in
                guard let self else { return }
                // Background time budget expired: pause cleanly without failing the import so it
                // resumes from the last committed SQLite batch on foreground.
                self.isImportPausedForBackgroundExpiry = true
                if let jobId = self.activeImportJob?.id,
                   self.activeImportJob?.status == "running" || self.activeImportJob?.status == "queued" {
                    self.pendingResumeImportJobId = jobId
                }
                self.endImportBackgroundTask()
            }
        }
    }

    private func endImportBackgroundTask() {
        guard importBackgroundTaskID != .invalid else { return }
        let id = importBackgroundTaskID
        importBackgroundTaskID = .invalid
        UIApplication.shared.endBackgroundTask(id)
    }

    nonisolated static func isLoopbackHost(_ rawHost: String?) -> Bool {
        let host = (rawHost ?? "").lowercased()
        return host == "127.0.0.1" || host == "localhost" || host == "::1"
    }

    private func persistLibraryToEmbeddedStoreAndSPA(forceWebViewSync: Bool = false) async {
        guard let encoded = try? JSONEncoder().encode(library),
              let jsonString = String(data: encoded, encoding: .utf8)
        else { return }

        await SinkSQLiteStore.shared.saveLibraryData(encoded)
        let signature = Self.librarySignature(for: library)

        // While the app is backgrounded without active WebView JS execution, avoid flooding
        // pendingJSCommands; SQLite is already up-to-date and we force-sync on foreground resume.
        let isBackground = UIApplication.shared.applicationState == .background
        if isBackground && !forceWebViewSync {
            lastSyncedLibrarySignature = ""
            return
        }

        lastSyncedLibrarySignature = signature
        let escaped = Self.encodeJSArray([jsonString])
        evalSink("window.__sinkExtension && window.__sinkExtension.syncLibraryJSON(\(escaped)[0]);")
    }

    private func mergeImportJobIntoLocalLibrary(_ job: SinkImportJob) {
        let plId = job.playlistId ?? "pl-\(job.id)"
        var tracks = library.tracks
        var trackIds: [String] = []

        for t in job.tracks {
            let track = SinkTrack(
                id: t.id,
                title: t.title,
                artist: t.artist,
                durationSec: t.durationSec,
                youtubeId: t.youtubeVideoId,
                youtubeTitle: t.youtubeTitle,
                matchStatus: t.matchStatus,
                matchNote: t.matchNote,
                artworkUrl: t.artworkUrl,
                sourceUrl: t.sourceUrl,
                platform: t.platform
            )
            tracks[track.id] = track
            trackIds.append(track.id)
        }

        let existingCreatedAt = library.playlists.first(where: { $0.id == plId })?.createdAt
        let playlist = SinkPlaylist(
            id: plId,
            name: job.playlistName.isEmpty ? "Импорт" : job.playlistName,
            description: job.message,
            trackIds: trackIds,
            createdAt: existingCreatedAt ?? Self.iso8601Formatter.string(from: Date()),
            sourceUrl: job.sourceUrl,
            platform: job.platform
        )

        var playlists = library.playlists
        if let idx = playlists.firstIndex(where: { $0.id == plId }) {
            playlists[idx] = playlist
        } else {
            playlists.insert(playlist, at: 0)
        }
        library = SinkLibraryState(playlists: playlists, tracks: tracks)
    }

    private func evalSink(_ js: String) {
        let wv = ensureSinkWebViewLoaded()
        if isAppReady {
            wv.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
        } else {
            pendingJSCommands.append(js)
            if pendingJSCommands.count > 24 {
                pendingJSCommands.removeFirst(pendingJSCommands.count - 24)
            }
        }
    }

    private static func encodeJSArray(_ strings: [String]) -> String {
        encodeJSValue(strings)
    }

    private static func encodeJSValue(_ value: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value),
              let json = String(data: data, encoding: .utf8)
        else { return "[]" }
        return json
    }

    // MARK: - In-Player YouTube Account Sign-In & First-Party 18+ Playback

    func refreshYouTubeAuthStatus(completion: ((Bool) -> Void)? = nil) {
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
            let signedIn = Self.hasSignedInYouTubeCookies(cookies)
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.isYouTubeSignedIn = signedIn
                self.pushYouTubeAuthStateToJS()
                completion?(signedIn)
            }
        }
    }

    nonisolated static func hasSignedInYouTubeCookies(_ cookies: [HTTPCookie]) -> Bool {
        let now = Date()
        for cookie in cookies {
            if let exp = cookie.expiresDate, exp <= now { continue }
            let domain = cookie.domain.lowercased()
            let isYouTubeOrGoogle =
                domain.contains("youtube.com") ||
                domain.contains("google.com")
            guard isYouTubeOrGoogle else { continue }
            let name = cookie.name
            if name == "SAPISID" || name == "__Secure-3PAPISID" || name == "__Secure-1PAPISID" {
                if !cookie.value.isEmpty { return true }
            }
            if name == "LOGIN_INFO" && cookie.value.count > 20 && !cookie.value.hasPrefix("AFmmF2swRQIhAL") {
                return true
            }
        }
        return false
    }

    private func pushYouTubeAuthStateToJS() {
        let flag = isYouTubeSignedIn ? "true" : "false"
        evalSink("window.__sinkExtension && window.__sinkExtension.setYouTubeAccountSignedIn(\(flag));")
    }

    func openYouTubeSignIn() {
        isYouTubeSignInPresented = true
    }

    func handleYouTubeSignInCompleted() {
        isYouTubeSignInPresented = false
        refreshYouTubeAuthStatus { [weak self] signedIn in
            guard let self, signedIn else { return }
            if let track = self.currentTrack, let vid = track.youtubeId, !vid.isEmpty {
                // Immediately play the blocked/18+ track via the signed-in in-app YouTube player.
                let hasError = !(self.player.embedError ?? "").isEmpty
                if hasError || !self.player.isPlaying {
                    self.startSignedInYouTubePlayback(trackId: track.id, videoId: vid)
                }
            }
        }
    }

    func signOutOfYouTube() {
        stopYouTubeAccountPlayback()
        let cookieStore = WKWebsiteDataStore.default().httpCookieStore
        cookieStore.getAllCookies { [weak self] cookies in
            let group = DispatchGroup()
            for cookie in cookies {
                let d = cookie.domain.lowercased()
                if d.contains("youtube.com") || d.contains("google.com") {
                    group.enter()
                    cookieStore.delete(cookie) {
                        group.leave()
                    }
                }
            }
            group.notify(queue: .main) {
                Task { @MainActor [weak self] in
                    self?.isYouTubeSignedIn = false
                    self?.pushYouTubeAuthStateToJS()
                }
            }
        }
    }

    /// Plays an age-restricted (18+) or embed-blocked video inside the app using a first-party
    /// `m.youtube.com/watch?v=...` WebView backed by `WKWebsiteDataStore.default()` (where the
    /// user's signed-in YouTube cookies live without third-party iframe ITP partitioning).
    func startSignedInYouTubePlayback(trackId: String, videoId: String) {
        guard isYouTubeSignedIn else {
            player.embedError = "Трек 18+ — войдите в аккаунт YouTube прямо в плеере, чтобы слушать внутри приложения"
            player.isPlaying = false
            return
        }
        guard let url = URL(string: "https://m.youtube.com/watch?v=\(videoId)&playsinline=1") else { return }

        // Pause the regular SPA iframe so two audio streams never overlap.
        evalSink("window.__sinkExtension && window.__sinkExtension.pause();")

        let wv: WKWebView
        if let existing = youtubeAccountWebView {
            wv = existing
        } else {
            wv = factory.makeBrowserWebView(
                isPrivate: false,
                isDesktopMode: false,
                settings: settings
            )
            let delegate = YouTubeAccountWebViewDelegate(controller: self)
            youtubeAccountWebViewDelegate = delegate
            wv.navigationDelegate = delegate
            youtubeAccountWebView = wv
        }

        accountPlaybackPollTask?.cancel()
        accountPlaybackTrackId = trackId
        accountPlaybackVideoId = videoId
        accountPlaybackDidStart = false
        isPlayingViaYouTubeAccount = true

        player.currentTrackId = trackId
        player.positionSec = 0
        player.isPlaying = true
        player.embedError = nil
        optimisticExpectedTrackId = trackId
        optimisticPlayerGuardUntil = Date().addingTimeInterval(3.5)
        nowPlayingBridge.activeWebView = wv
        syncNativeNowPlaying(force: true)

        wv.load(URLRequest(url: url))
        startAccountPlaybackPolling(for: trackId, videoId: videoId)
    }

    func stopYouTubeAccountPlayback() {
        accountPlaybackPollTask?.cancel()
        accountPlaybackPollTask = nil
        accountPlaybackTrackId = nil
        accountPlaybackVideoId = nil
        accountPlaybackDidStart = false
        if isPlayingViaYouTubeAccount {
            isPlayingViaYouTubeAccount = false
            if let wv = youtubeAccountWebView {
                wv.evaluateJavaScript(
                    "document.querySelectorAll('video,audio').forEach(function(m){try{m.pause();}catch(_){}});",
                    in: nil,
                    in: .page,
                    completionHandler: nil
                )
                wv.loadHTMLString("", baseURL: nil)
            }
            if let sinkWV = sinkWebView {
                nowPlayingBridge.activeWebView = sinkWV
            }
        }
    }

    fileprivate func recoverYouTubeAccountWebViewAfterTermination() {
        guard isPlayingViaYouTubeAccount,
              let trackId = accountPlaybackTrackId,
              let videoId = accountPlaybackVideoId,
              !videoId.isEmpty,
              let wv = youtubeAccountWebView,
              let url = URL(string: "https://m.youtube.com/watch?v=\(videoId)&playsinline=1")
        else { return }
        accountPlaybackDidStart = false
        wv.load(URLRequest(url: url))
        startAccountPlaybackPolling(for: trackId, videoId: videoId)
    }

    private func controlYouTubeAccountWebView(play: Bool) {
        guard let wv = youtubeAccountWebView else { return }
        let js = play
            ? "(function(){window.__sinkBrowserMediaGuard&&window.__sinkBrowserMediaGuard.armTrackSwitchPlayback&&window.__sinkBrowserMediaGuard.armTrackSwitchPlayback();var v=document.querySelector('video');if(v){v.muted=false;v.play&&v.play().catch(function(){});}})();"
            : "(function(){window.__sinkBrowserMediaGuard&&window.__sinkBrowserMediaGuard.markUserPause&&window.__sinkBrowserMediaGuard.markUserPause();var v=document.querySelector('video');if(v&&v.pause){v.pause();}})();"
        wv.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    private func seekYouTubeAccountWebView(to seconds: Double) {
        guard let wv = youtubeAccountWebView else { return }
        let js = "(function(){var v=document.querySelector('video');if(v&&isFinite(v.duration)&&v.duration>0){v.currentTime=Math.max(0,Math.min(\(seconds),v.duration-0.1));}})();"
        wv.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    private func startAccountPlaybackPolling(for trackId: String, videoId: String) {
        accountPlaybackPollTask?.cancel()
        accountPlaybackPollTask = Task { @MainActor [weak self] in
            var polls = 0
            while !Task.isCancelled {
                let intervalNs: UInt64 = (self?.player.isPlaying == true) ? 500_000_000 : 1_500_000_000
                try? await Task.sleep(nanoseconds: intervalNs)
                guard !Task.isCancelled, let self else { return }
                guard self.isPlayingViaYouTubeAccount,
                      self.accountPlaybackTrackId == trackId,
                      let wv = self.youtubeAccountWebView
                else { return }

                polls += 1
                let wantsPlay = self.player.isPlaying
                let pollJS = """
                (function() {
                  window.__sinkIsAccountPlaybackWebView = true;
                  // Auto-confirm YouTube age-verification / content-warning gate for signed-in 18+ accounts
                  var confirmBtns = document.querySelectorAll('button, [role="button"], ytm-button-renderer button');
                  for (var i = 0; i < confirmBtns.length; i++) {
                    var b = confirmBtns[i];
                    var txt = (b.textContent || b.getAttribute('aria-label') || '').trim().toLowerCase();
                    if (txt && (txt.indexOf('i understand') !== -1 || txt.indexOf('wish to proceed') !== -1 || txt === 'подтвердить' || txt === 'продолжить' || txt.indexOf('я понимаю') !== -1)) {
                      try { b.click(); } catch (_) {}
                    }
                  }
                  var v = document.querySelector('video');
                  if (!v) return { found: false };
                  if (\(wantsPlay ? "true" : "false") && !v.ended) {
                    if (v.muted || v.volume === 0) {
                      if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.ensureAudiblePlayback) {
                        window.__sinkBrowserMediaGuard.ensureAudiblePlayback();
                      } else {
                        try { v.muted = false; if (v.volume === 0) v.volume = 1; } catch (_) {}
                      }
                    }
                    if (v.paused) {
                      try { v.muted = false; } catch (_) {}
                      try { v.play().catch(function(){}); } catch (_) {}
                      if (!v.currentTime && !window.__sinkAccountClickedBigPlay) {
                        var bigPlay = document.querySelector('.ytp-large-play-button, button[aria-label*="Play" i], button[aria-label*="Воспроизвести" i]');
                        if (bigPlay) {
                          window.__sinkAccountClickedBigPlay = true;
                          try { bigPlay.click(); } catch (_) {}
                        }
                      }
                    }
                  }
                  return {
                    found: true,
                    currentTime: Number(v.currentTime) || 0,
                    duration: isFinite(v.duration) ? Number(v.duration) : 0,
                    paused: Boolean(v.paused),
                    ended: Boolean(v.ended)
                  };
                })();
                """

                wv.evaluateJavaScript(pollJS, in: nil, in: .page) { [weak self] result in
                    Task { @MainActor [weak self] in
                        guard let self,
                              self.isPlayingViaYouTubeAccount,
                              self.accountPlaybackTrackId == trackId,
                              case .success(let value) = result,
                              let dict = value as? [String: Any],
                              (dict["found"] as? Bool) == true
                        else { return }

                        let currentTime = dict["currentTime"] as? Double ?? 0
                        let duration = dict["duration"] as? Double ?? 0
                        let paused = dict["paused"] as? Bool ?? true
                        let ended = dict["ended"] as? Bool ?? false

                        var needsNowPlayingSync = false
                        if !paused && currentTime > 0.2 {
                            if !self.accountPlaybackDidStart {
                                self.accountPlaybackDidStart = true
                                needsNowPlayingSync = true
                            }
                        }
                        self.player.positionSec = currentTime
                        if duration > 0, var t = self.library.tracks[trackId], t.durationSec <= 0 {
                            t.durationSec = duration.rounded()
                            var updatedTracks = self.library.tracks
                            updatedTracks[trackId] = t
                            self.library = SinkLibraryState(
                                playlists: self.library.playlists,
                                tracks: updatedTracks
                            )
                            needsNowPlayingSync = true
                        }
                        if ended && self.accountPlaybackDidStart {
                            self.nextTrack()
                        } else if self.accountPlaybackDidStart && paused != !self.player.isPlaying && polls > 4 {
                            // Only sync a passive pause back to SwiftUI when foregrounded (or on
                            // explicit resume), so a transient iOS screen-lock WebKit pause never
                            // flips `player.isPlaying = false` before MediaBackgroundingScript resumes.
                            if !paused || UIApplication.shared.applicationState == .active {
                                self.player.isPlaying = !paused
                                needsNowPlayingSync = true
                            }
                        }
                        if needsNowPlayingSync {
                            self.syncNativeNowPlaying(force: true)
                        }
                    }
                }
            }
        }
    }

    // MARK: - WKScriptMessageHandler
    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "sinkExtensionBridge",
              let dict = message.body as? [String: Any],
              let msgType = dict["type"] as? String
        else { return }

        if msgType == "sinkAppReady" {
            Task { @MainActor in
                self.isLoaded = true
                self.isWebViewPageReady = true
                self.isAppReady = true
                self.fallbackFlushTask?.cancel()
                self.pushYouTubeAuthStateToJS()
                self.syncCurrentLibraryIfNeeded()
                self.flushPendingCommands()
            }
            return
        }

        if msgType == "requestYouTubeAccountPlayback" {
            let trackId = (dict["trackId"] as? String) ?? ""
            let videoId = (dict["videoId"] as? String) ?? ""
            guard !trackId.isEmpty, !videoId.isEmpty else { return }
            Task { @MainActor in
                if self.isYouTubeSignedIn {
                    self.startSignedInYouTubePlayback(trackId: trackId, videoId: videoId)
                }
            }
            return
        }

        guard msgType == "sinkState" else { return }
        guard let jsonData = try? JSONSerialization.data(withJSONObject: dict) else { return }

        struct BridgePayload: Decodable {
            let appReady: Bool?
            let library: SinkLibraryState?
            let player: SinkPlayerState?
        }

        guard let parsed = try? JSONDecoder().decode(BridgePayload.self, from: jsonData) else { return }

        Task { @MainActor in
            self.isLoaded = true
            let hadPendingBeforeFlush = !self.pendingJSCommands.isEmpty
            if parsed.appReady == true {
                self.isWebViewPageReady = true
                self.isAppReady = true
                self.fallbackFlushTask?.cancel()
                self.flushPendingCommands()
            }
            self.connectionStatus = "Локальный Синк активен (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
            if let lib = parsed.library {
                if !lib.playlists.isEmpty || !lib.tracks.isEmpty || self.library.playlists.isEmpty {
                    let sig = Self.librarySignature(for: lib)
                    if sig != self.lastSyncedLibrarySignature || self.library.tracks.isEmpty {
                        self.library = lib
                        self.lastSyncedLibrarySignature = sig
                    }
                }
            }
            if let p = parsed.player {
                // While playing a 18+/restricted track directly via the signed-in first-party
                // YouTube account WebView, never let the paused SPA iframe overwrite player state.
                if self.isPlayingViaYouTubeAccount {
                    return
                }
                // Never let a pre-ready DOMContentLoaded snapshot or an in-flight snapshot
                // clobber an active optimistic play/skip tap before queued commands commit.
                let isPreReadyClobber = (parsed.appReady != true && (self.player.isPlaying || self.player.currentTrackId != nil))
                let trackMismatch = self.optimisticExpectedTrackId != nil && p.currentTrackId != self.optimisticExpectedTrackId
                // Issue #37: while locked/backgrounded, WebKit may briefly pause the YouTube
                // <video> and the SPA emits isPlaying=false. Accepting that would rewrite
                // MPNowPlayingInfoCenter to rate 0 / lose ownership so Lock Screen controls
                // disappear even though MediaBackgroundingScript is still recovering audio.
                // Only honor an explicit native pause() (player already false) or foreground.
                var incoming = p
                let appInBackground = UIApplication.shared.applicationState != .active
                if appInBackground && self.player.isPlaying && !incoming.isPlaying {
                    incoming.isPlaying = true
                }
                let playMismatch = incoming.isPlaying != self.player.isPlaying
                let isGuardActive = Date() < self.optimisticPlayerGuardUntil && (playMismatch || trackMismatch)
                if !hadPendingBeforeFlush && !isPreReadyClobber && !isGuardActive {
                    // Never wipe a cached native currentTrackId with a blank pre-hydration SPA player
                    if incoming.currentTrackId != nil || self.player.currentTrackId == nil || !self.player.isPlaying {
                        self.player = incoming
                        if incoming.currentTrackId != nil {
                            self.persistCachedPlayerSnapshot(incoming)
                        }
                    }
                    if !trackMismatch && !playMismatch {
                        self.optimisticExpectedTrackId = nil
                        self.optimisticPlayerGuardUntil = .distantPast
                    }
                }
                if self.player.isPlaying, let wv = self.sinkWebView {
                    self.nowPlayingBridge.activeWebView = wv
                }
                self.syncNativeNowPlaying(force: appInBackground && self.player.isPlaying)
            }
        }
    }

    private static func loadBridgeScript() -> String {
        if let url = Bundle.main.url(forResource: "SinkBridgeScript", withExtension: "js"),
           let src = try? String(contentsOf: url, encoding: .utf8) {
            return src
        }
        return ""
    }
}

/// Hard-locks the embedded Sink WKWebView main frame to loopback (`127.0.0.1` / `localhost`)
/// while permitting YouTube embed subframes and recovering automatically from load or process failures.
@MainActor
private final class SinkWebViewDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    weak var controller: SinkExtensionController?
    private var lastTerminationReloadAt: Date = .distantPast

    init(controller: SinkExtensionController) {
        self.controller = controller
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        controller?.markWebViewNavigationFinished()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        controller?.handleWebViewNavigationFailure(error: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        controller?.handleWebViewNavigationFailure(error: error)
    }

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
        let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true

        if isMainFrame {
            // Main frame of Sink's internal WebView MUST NEVER navigate to any remote host
            // (eliminates any chance of hitting Cursor/Grok cloud apps or external YouTube pages).
            if scheme == "about" || scheme == "data" || scheme == "blob" {
                decisionHandler(.allow)
                return
            }
            if (scheme == "http" || scheme == "https"), SinkExtensionController.isLoopbackHost(url.host) {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            return
        }

        // Subframes (YouTube IFrame player & its internal media frames)
        if ["http", "https", "about", "data", "blob", "javascript"].contains(scheme) {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        // Never allow popups from the hidden Sink player WebView to hijack browsing tabs.
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let now = Date()
        guard now.timeIntervalSince(lastTerminationReloadAt) > 3.0 else { return }
        lastTerminationReloadAt = now
        controller?.reloadSinkWebView()
    }
}

/// Recovers the signed-in first-party YouTube 18+ WebView if iOS terminates its WebContent process.
@MainActor
private final class YouTubeAccountWebViewDelegate: NSObject, WKNavigationDelegate {
    weak var controller: SinkExtensionController?
    private var lastTerminationReloadAt: Date = .distantPast

    init(controller: SinkExtensionController) {
        self.controller = controller
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let now = Date()
        guard now.timeIntervalSince(lastTerminationReloadAt) > 3.0 else { return }
        lastTerminationReloadAt = now
        controller?.recoverYouTubeAccountWebViewAfterTermination()
    }
}
