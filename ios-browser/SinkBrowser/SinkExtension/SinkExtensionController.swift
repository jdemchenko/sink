import Foundation
import UIKit
import WebKit

/// First-class built-in Синк browser extension engine.
/// Owns a persistent background WKWebView running the local embedded Sink SPA (`http://127.0.0.1:<port>/app/library`)
/// so audio continues seamlessly while browsing other tabs, bridges library/player state into native
/// SwiftUI chrome, and supports one-tap import from any open browser tab without external cloud hosting.
@MainActor
final class SinkExtensionController: NSObject, ObservableObject, WKScriptMessageHandler {
    enum ExtensionTab: String, CaseIterable, Identifiable {
        case player = "Плеер"
        case library = "Медиатека"
        case importLink = "Импорт"
        case webApp = "Веб-Синк"

        var id: String { rawValue }
        var icon: String {
            switch self {
            case .player: return "waveform.circle.fill"
            case .library: return "music.note.list"
            case .importLink: return "link.badge.plus"
            case .webApp: return "globe"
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
    @Published var isWebEmbedVisible: Bool = false
    @Published var connectionStatus: String = "Готов к работе"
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
    /// Dedicated URLSession with system proxies disabled so loopback (`127.0.0.1`) requests
    /// are never intercepted by a device HTTP/PAC proxy and rejected with 403 Forbidden.
    private let directLocalSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 30
        return URLSession(configuration: config)
    }()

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
        settings.sinkBaseURL.appendingPathComponent("app/library")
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
        hydrateLibraryFromEmbeddedStore()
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
            }
        }
    }

    func ensureSinkWebViewLoaded() -> WKWebView {
        if settings.useEmbeddedSinkServer {
            SinkEmbeddedServer.shared.ensureRunning()
        }
        if let sinkWebView { return sinkWebView }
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
        self.fallbackFlushTask?.cancel()
        self.sinkWebView = wv
        let appURL = initialAppURL
        wv.load(URLRequest(url: appURL))
        connectionStatus = settings.useEmbeddedSinkServer
            ? "Встроенный Синк (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
            : "Подключение к \(appURL.host ?? "Синку")…"
        return wv
    }

    func reloadSinkWebView() {
        if settings.useEmbeddedSinkServer {
            SinkEmbeddedServer.shared.ensureRunning()
        }
        isWebViewPageReady = false
        isAppReady = false
        fallbackFlushTask?.cancel()
        let wv = ensureSinkWebViewLoaded()
        let appURL = initialAppURL
        wv.load(URLRequest(url: appURL))
        connectionStatus = settings.useEmbeddedSinkServer
            ? "Встроенный Синк (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
            : "Подключение к \(appURL.host ?? "Синку")…"
    }

    fileprivate func markWebViewNavigationFinished() {
        isWebViewPageReady = true
        if isAppReady {
            flushPendingCommands()
            return
        }
        // Wait for `sinkAppReady` from React so queued cold-start commands run directly against
        // `window.__sinkApp`. Keep a 2.5s safety fallback for legacy external servers without it.
        fallbackFlushTask?.cancel()
        fallbackFlushTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            guard let self, !Task.isCancelled, !self.isAppReady else { return }
            self.flushPendingCommands(allowBeforeAppReady: true)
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

    // MARK: - Playback Controls (Native Chrome → Sink SPA)

    private func firstPlayableTrackAndPlaylist() -> (SinkTrack, SinkPlaylist?)? {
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
        if currentTrack == nil || currentTrack?.isPlayable != true {
            if let (firstTrack, firstPlaylist) = firstPlayableTrackAndPlaylist() {
                playTrack(firstTrack, in: firstPlaylist)
                return
            }
        }
        let targetPlaying = !player.isPlaying
        player.isPlaying = targetPlaying
        optimisticPlayerGuardUntil = Date().addingTimeInterval(0.6)
        syncCurrentLibraryIfNeeded()
        // Use explicit play() / pause() instead of ambiguous togglePlay() so cold-start
        // queued commands never accidentally invert state against an unhydrated SPA.
        if targetPlaying {
            evalSink("window.__sinkExtension && window.__sinkExtension.play();")
        } else {
            evalSink("window.__sinkExtension && window.__sinkExtension.pause();")
        }
    }

    func play() {
        if currentTrack == nil || currentTrack?.isPlayable != true {
            if let (firstTrack, firstPlaylist) = firstPlayableTrackAndPlaylist() {
                playTrack(firstTrack, in: firstPlaylist)
                return
            }
        }
        player.isPlaying = true
        optimisticPlayerGuardUntil = Date().addingTimeInterval(0.6)
        syncCurrentLibraryIfNeeded()
        evalSink("window.__sinkExtension && window.__sinkExtension.play();")
    }

    func pause() {
        player.isPlaying = false
        optimisticPlayerGuardUntil = Date().addingTimeInterval(0.6)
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
                optimisticPlayerGuardUntil = Date().addingTimeInterval(0.75)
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
            optimisticPlayerGuardUntil = Date().addingTimeInterval(0.75)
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

    func toggleVideoDock() {
        player.videoOpen.toggle()
        evalSink("window.__sinkExtension && window.__sinkExtension.toggleVideoDock();")
    }

    func clearEmbedError() {
        player.embedError = nil
        evalSink("window.__sinkExtension && window.__sinkExtension.clearEmbedError();")
    }

    func retryCurrentTrack() {
        guard let track = currentTrack else { return }
        clearEmbedError()
        let queueIds = player.orderedQueue.isEmpty ? player.queue : player.orderedQueue
        let args = Self.encodeJSValue([track.id, queueIds.isEmpty ? [track.id] : queueIds])
        evalSink("window.__sinkExtension && window.__sinkExtension.playTrackById(\(args)[0], \(args)[1]);")
    }

    func seek(to seconds: Double) {
        let clamped = max(0, seconds)
        player.positionSec = clamped
        evalSink("window.__sinkExtension && window.__sinkExtension.seekTo(\(clamped));")
    }

    func playTrack(_ track: SinkTrack, in playlist: SinkPlaylist? = nil) {
        let resolvedPlaylist = playlist ?? library.playlists.first(where: { $0.trackIds.contains(track.id) })
        let rawQueue = resolvedPlaylist?.trackIds ?? [track.id]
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
        optimisticPlayerGuardUntil = Date().addingTimeInterval(0.75)

        syncCurrentLibraryIfNeeded()
        let args = Self.encodeJSValue([track.id, queue])
        evalSink("window.__sinkExtension && window.__sinkExtension.playTrackById(\(args)[0], \(args)[1]);")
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
        optimisticPlayerGuardUntil = Date().addingTimeInterval(0.75)

        syncCurrentLibraryIfNeeded()
        let args = Self.encodeJSValue([track.id, queueIds])
        evalSink("window.__sinkExtension && window.__sinkExtension.playTrackById(\(args)[0], \(args)[1]);")
    }

    func shufflePlaylist(_ playlist: SinkPlaylist) {
        player.shuffle = true
        syncCurrentLibraryIfNeeded()
        let args = Self.encodeJSArray([playlist.id])
        evalSink("window.__sinkExtension && window.__sinkExtension.shufflePlaylist(\(args)[0], true);")
    }

    private func syncCurrentLibraryIfNeeded() {
        guard !isAppReady,
              !library.tracks.isEmpty,
              let encoded = try? JSONEncoder().encode(library),
              let jsonString = String(data: encoded, encoding: .utf8)
        else { return }
        let escaped = Self.encodeJSArray([jsonString])
        evalSink("window.__sinkExtension && window.__sinkExtension.syncLibraryJSON(\(escaped)[0]);")
    }

    func loadDemoPlaylist() {
        evalSink("window.__sinkExtension && window.__sinkExtension.loadDemoLibrary();")
    }

    // MARK: - Progressive URL Import (Spotify / Yandex Music / YouTube → Sink API + SPA)

    func importURL(_ urlString: String, customPlaylistName: String = "") async {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            importError = "Вставьте ссылку Spotify, Яндекс Музыки или YouTube."
            return
        }

        isImporting = true
        importError = nil
        activeImportJob = nil

        if settings.useEmbeddedSinkServer {
            SinkEmbeddedServer.shared.ensureRunning()
        }
        _ = ensureSinkWebViewLoaded()

        var useLocalEngine = settings.useEmbeddedSinkServer || Self.isLoopbackURL(settings.sinkBaseURL)

        do {
            var job: SinkImportJob
            if useLocalEngine {
                let publicJob = try await SinkImportEngine.shared.startImport(
                    url: trimmed,
                    playlistName: customPlaylistName
                )
                job = SinkImportJob(from: publicJob)
            } else {
                do {
                    job = try await startImportAPI(url: trimmed, playlistName: customPlaylistName)
                } catch let nsErr as NSError where nsErr.code == 403 {
                    // External host returned 403 (e.g. geo-block on legacy cloud server):
                    // transparently switch to the built-in local engine so guest use never 403s.
                    settings.useEmbeddedSinkServer = true
                    if BrowserSettings.isBlockedLegacyRemoteHost(settings.sinkBaseURLString) {
                        settings.sinkBaseURLString = ""
                    }
                    SinkEmbeddedServer.shared.ensureRunning()
                    reloadSinkWebView()
                    useLocalEngine = true
                    let publicJob = try await SinkImportEngine.shared.startImport(
                        url: trimmed,
                        playlistName: customPlaylistName
                    )
                    job = SinkImportJob(from: publicJob)
                }
            }

            activeImportJob = job
            mergeImportJobIntoLocalLibrary(job)
            await persistLibraryToEmbeddedStoreAndSPA()

            while job.status == "queued" || job.status == "running" {
                try await Task.sleep(nanoseconds: 150_000_000)
                if useLocalEngine {
                    let stepped = try await SinkImportEngine.shared.stepImport(jobId: job.id)
                    job = SinkImportJob(from: stepped)
                } else {
                    job = try await stepImportAPI(jobId: job.id)
                }
                activeImportJob = job
                mergeImportJobIntoLocalLibrary(job)
                await persistLibraryToEmbeddedStoreAndSPA()
            }

            if job.status == "failed" {
                importError = job.error ?? "Не удалось завершить импорт"
            }
        } catch {
            importError = error.localizedDescription
        }

        isImporting = false
    }

    private static func isLoopbackURL(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        return host == "127.0.0.1" || host == "localhost" || host == "::1"
    }

    private func persistLibraryToEmbeddedStoreAndSPA() async {
        guard let encoded = try? JSONEncoder().encode(library),
              let jsonString = String(data: encoded, encoding: .utf8)
        else { return }

        if settings.useEmbeddedSinkServer {
            await SinkSQLiteStore.shared.saveLibraryData(encoded)
        }

        let escaped = Self.encodeJSArray([jsonString])
        evalSink("window.__sinkExtension && window.__sinkExtension.syncLibraryJSON(\(escaped)[0]);")
    }

    private func startImportAPI(url: String, playlistName: String) async throws -> SinkImportJob {
        let endpoint = settings.sinkBaseURL.appendingPathComponent("api/import/url")
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "url": url,
            "playlistName": playlistName,
        ])

        let session = Self.isLoopbackURL(endpoint) ? directLocalSession : URLSession.shared
        let (data, response) = try await session.data(for: request)
        return try decodeImportResponse(data: data, response: response)
    }

    private func stepImportAPI(jobId: String) async throws -> SinkImportJob {
        let endpoint = settings.sinkBaseURL.appendingPathComponent("api/import/jobs/\(jobId)/step")
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        let session = Self.isLoopbackURL(endpoint) ? directLocalSession : URLSession.shared
        let (data, response) = try await session.data(for: request)
        return try decodeImportResponse(data: data, response: response)
    }

    private func decodeImportResponse(data: Data, response: URLResponse) throws -> SinkImportJob {
        struct Envelope: Decodable {
            let ok: Bool?
            let job: SinkImportJob?
            let error: String?
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if let decoded = try? JSONDecoder().decode(Envelope.self, from: data) {
            if let job = decoded.job, decoded.ok != false {
                return job
            }
            throw NSError(
                domain: "SinkImport",
                code: status,
                userInfo: [NSLocalizedDescriptionKey: decoded.error ?? "Сервер Синка вернул ошибку (\(status))"]
            )
        }
        throw NSError(
            domain: "SinkImport",
            code: status,
            userInfo: [NSLocalizedDescriptionKey: "Сервер Синка вернул неожиданный ответ (\(status))"]
        )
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
            self.connectionStatus = self.settings.useEmbeddedSinkServer
                ? "Локальный Синк активен (127.0.0.1:\(SinkEmbeddedServer.shared.port))"
                : "Синхронизировано с \(self.settings.sinkBaseURL.host ?? "Синк")"
            if let lib = parsed.library {
                if !lib.playlists.isEmpty || !lib.tracks.isEmpty || self.library.playlists.isEmpty {
                    self.library = lib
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
                    self.player = p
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

/// Handles navigation, OAuth popups (Telegram / Google login), and WebContent process recovery
/// for the embedded persistent Sink WKWebView.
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
        if ["http", "https", "about", "data", "blob", "javascript"].contains(scheme) {
            decisionHandler(.allow)
            return
        }
        if scheme == "tg" && UIApplication.shared.canOpenURL(url) {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        let host = url.host?.lowercased() ?? ""
        if host.contains("oauth.telegram.org") || host.contains("t.me") || host.contains("accounts.google.com") {
            webView.load(URLRequest(url: url))
            return nil
        }
        if url.scheme?.hasPrefix("http") == true {
            controller?.onOpenExternalURLInTab?(url)
        }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let now = Date()
        guard now.timeIntervalSince(lastTerminationReloadAt) > 3.0 else { return }
        lastTerminationReloadAt = now
        webView.reload()
    }
}
