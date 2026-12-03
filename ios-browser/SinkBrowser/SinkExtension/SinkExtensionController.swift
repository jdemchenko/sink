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

    var onOpenExternalURLInTab: ((URL) -> Void)?

    private let factory: BrowserWebViewFactory
    private let settings: BrowserSettings
    private let nowPlayingBridge: NowPlayingBridge
    private let bridgeScriptSource: String
    private var sinkWebViewDelegate: SinkWebViewDelegate?
    private var isWebViewPageReady: Bool = false
    private var pendingJSCommands: [String] = []
    private var optimisticPlayerGuardUntil: Date = .distantPast
    private var optimisticExpectedTrackId: String?
    private var fallbackFlushTask: Task<Void, Never>?
    private var navigationRetryCount: Int = 0
    private var lastSyncedLibrarySignature: String = ""
    private var importRunnerTask: Task<Void, Never>?
    private var importBackgroundTaskID: UIBackgroundTaskIdentifier = .invalid
    private var isImportPausedForBackgroundExpiry: Bool = false
    private var pendingResumeImportJobId: String?

    private static let cachedPlayerStateKey = "sink.native.lastPlayerSnapshot.v1"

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

    private func persistCachedPlayerSnapshot(_ state: SinkPlayerState) {
        var snapshot = state
        snapshot.isPlaying = false
        snapshot.shuffle = false
        snapshot.embedError = nil
        if let encoded = try? JSONEncoder().encode(snapshot) {
            UserDefaults.standard.set(encoded, forKey: Self.cachedPlayerStateKey)
        }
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
        SinkEmbeddedServer.shared.ensureRunning()
        if let sinkWebView {
            let expectedPort = Int(SinkEmbeddedServer.shared.port)
            if let currentURL = sinkWebView.url,
               let host = currentURL.host?.lowercased(),
               (host == "127.0.0.1" || host == "localhost"),
               currentURL.port == expectedPort {
                return sinkWebView
            }
            if sinkWebView.url == nil && sinkWebView.isLoading {
                return sinkWebView
            }
            // Existing WebView drifted to a dead port or non-loopback URL: reload embedded SPA.
            isWebViewPageReady = false
            isAppReady = false
            lastSyncedLibrarySignature = ""
            fallbackFlushTask?.cancel()
            sinkWebView.load(URLRequest(url: initialAppURL))
            connectionStatus = "Встроенный Синк (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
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
        wv.load(URLRequest(url: initialAppURL))
        connectionStatus = "Встроенный Синк (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
        return wv
    }

    /// Verifies that the local loopback server is running and the embedded Sink WebView is still
    /// pointed at the active port (e.g. after returning from background or clearing website data).
    func ensureEmbeddedWebViewHealthy(forceReload: Bool = false) {
        SinkEmbeddedServer.shared.ensureRunning()
        if forceReload {
            reloadSinkWebView()
            return
        }
        guard let wv = sinkWebView else {
            _ = ensureSinkWebViewLoaded()
            return
        }
        let expectedPort = Int(SinkEmbeddedServer.shared.port)
        let urlMatches = wv.url?.port == expectedPort
            && Self.isLoopbackHost(wv.url?.host)
        if !urlMatches || (!isAppReady && !wv.isLoading) {
            reloadSinkWebView()
        }
    }

    func reloadSinkWebView() {
        SinkEmbeddedServer.shared.ensureRunning()
        isWebViewPageReady = false
        isAppReady = false
        navigationRetryCount = 0
        lastSyncedLibrarySignature = ""
        fallbackFlushTask?.cancel()
        let wv = ensureSinkWebViewLoaded()
        wv.load(URLRequest(url: initialAppURL))
        connectionStatus = "Встроенный Синк (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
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
            SinkEmbeddedServer.shared.ensureRunning()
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
        if let cur = currentTrack, cur.isPlayable {
            let targetPlaying = !player.isPlaying
            player.isPlaying = targetPlaying
            player.embedError = nil
            optimisticExpectedTrackId = cur.id
            optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.2 : 4.5)
            syncCurrentLibraryIfNeeded()
            if targetPlaying {
                // On cold start, always send playTrackById(cur.id, queue, cur) rather than bare play()
                // so the SPA plays even if its localStorage was cleared or hasn't hydrated player state yet.
                let queue = player.orderedQueue.isEmpty ? (player.queue.isEmpty ? [cur.id] : player.queue) : player.orderedQueue
                sendPlayTrackCommand(track: cur, queue: queue)
            } else {
                evalSink("window.__sinkExtension && window.__sinkExtension.pause();")
            }
            return
        }
        if let (firstTrack, firstPlaylist) = firstPlayableTrackAndPlaylist() {
            playTrack(firstTrack, in: firstPlaylist)
        }
    }

    func play() {
        if let cur = currentTrack, cur.isPlayable {
            player.isPlaying = true
            player.embedError = nil
            optimisticExpectedTrackId = cur.id
            optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.2 : 4.5)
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
        player.isPlaying = false
        optimisticPlayerGuardUntil = Date().addingTimeInterval(1.2)
        evalSink("window.__sinkExtension && window.__sinkExtension.pause();")
    }

    func stopAndClearActiveTrack() {
        player.isPlaying = false
        player.currentTrackId = nil
        player.positionSec = 0
        player.embedError = nil
        optimisticExpectedTrackId = nil
        optimisticPlayerGuardUntil = Date().addingTimeInterval(1.2)
        persistCachedPlayerSnapshot(player)
        evalSink("window.__sinkExtension && window.__sinkExtension.pause();")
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
        let resolved = resolvedPlayableQueue(for: player.currentTrackId)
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
                optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.2 : 4.5)
                persistCachedPlayerSnapshot(player)
            }
        }
        syncCurrentLibraryIfNeeded()
        evalSink("window.__sinkExtension && window.__sinkExtension.nextTrack();")
    }

    func prevTrack() {
        let resolved = resolvedPlayableQueue(for: player.currentTrackId)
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
            optimisticPlayerGuardUntil = Date().addingTimeInterval(isAppReady ? 2.2 : 4.5)
            persistCachedPlayerSnapshot(player)
        }
        syncCurrentLibraryIfNeeded()
        evalSink("window.__sinkExtension && window.__sinkExtension.prevTrack();")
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

        syncCurrentLibraryIfNeeded()
        sendPlayShuffledQueueCommand(
            track: firstTrack,
            shuffledQueue: shuffledIds,
            orderedQueue: orderedPlayableIds
        )
    }

    private func playTrack(_ track: SinkTrack, queueIds rawQueue: [String]) {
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

        syncCurrentLibraryIfNeeded()
        sendPlayTrackCommand(track: track, queue: queue)
    }

    func playTrackFromQueue(_ track: SinkTrack) {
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
        let sig = "\(library.playlists.count):\(library.tracks.count):\(library.playlists.first?.id ?? "")"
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
        let signature = "\(library.playlists.count):\(library.tracks.count):\(library.playlists.first?.id ?? "")"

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

        let playlist = SinkPlaylist(
            id: plId,
            name: job.playlistName.isEmpty ? "Импорт" : job.playlistName,
            description: job.message,
            trackIds: trackIds,
            createdAt: ISO8601DateFormatter().string(from: Date()),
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
                self.syncCurrentLibraryIfNeeded()
                self.flushPendingCommands()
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
                    self.library = lib
                    self.lastSyncedLibrarySignature = "\(lib.playlists.count):\(lib.tracks.count):\(lib.playlists.first?.id ?? "")"
                }
            }
            if let p = parsed.player {
                // Never let a pre-ready DOMContentLoaded snapshot or an in-flight snapshot
                // clobber an active optimistic play/skip tap before queued commands commit.
                let isPreReadyClobber = (parsed.appReady != true && (self.player.isPlaying || self.player.currentTrackId != nil))
                let trackMismatch = self.optimisticExpectedTrackId != nil && p.currentTrackId != self.optimisticExpectedTrackId
                let playMismatch = p.isPlaying != self.player.isPlaying
                let isGuardActive = Date() < self.optimisticPlayerGuardUntil && (playMismatch || trackMismatch)
                if !hadPendingBeforeFlush && !isPreReadyClobber && !isGuardActive {
                    // Never wipe a cached native currentTrackId with a blank pre-hydration SPA player
                    if p.currentTrackId != nil || self.player.currentTrackId == nil || !self.player.isPlaying {
                        self.player = p
                        if p.currentTrackId != nil {
                            self.persistCachedPlayerSnapshot(p)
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
