import Foundation
import UIKit
import WebKit

/// First-class built-in Синк browser extension engine.
/// Owns a persistent background WKWebView running `sink.apps.grok.bot` so audio continues
/// seamlessly while browsing other tabs, bridges library/player state into native SwiftUI chrome,
/// and supports one-tap import from any open browser tab.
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
    @Published var connectionStatus: String = "Готов к работе"
    @Published private(set) var sinkWebView: WKWebView?

    var onOpenExternalURLInTab: ((URL) -> Void)?

    private let factory: BrowserWebViewFactory
    private let settings: BrowserSettings
    private let nowPlayingBridge: NowPlayingBridge
    private let bridgeScriptSource: String
    private var sinkWebViewDelegate: SinkWebViewDelegate?

    var currentTrack: SinkTrack? {
        guard let id = player.currentTrackId else { return nil }
        return library.tracks[id]
    }

    var hasActiveTrack: Bool {
        currentTrack != nil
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
        seedOfflineFallbackIfNeeded()
    }

    func ensureSinkWebViewLoaded() -> WKWebView {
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

        self.sinkWebView = wv
        wv.load(URLRequest(url: settings.sinkBaseURL))
        connectionStatus = "Подключение к \(settings.sinkBaseURL.host ?? "Синку")…"
        return wv
    }

    func reloadSinkWebView() {
        let wv = ensureSinkWebViewLoaded()
        wv.load(URLRequest(url: settings.sinkBaseURL))
    }

    // MARK: - Playback Controls (Native Chrome → Sink SPA)

    func togglePlay() {
        evalSink("window.__sinkExtension && window.__sinkExtension.togglePlay();")
        player.isPlaying.toggle()
    }

    func play() {
        evalSink("window.__sinkExtension && window.__sinkExtension.play();")
        player.isPlaying = true
    }

    func pause() {
        evalSink("window.__sinkExtension && window.__sinkExtension.pause();")
        player.isPlaying = false
    }

    func nextTrack() {
        evalSink("window.__sinkExtension && window.__sinkExtension.nextTrack();")
    }

    func prevTrack() {
        evalSink("window.__sinkExtension && window.__sinkExtension.prevTrack();")
    }

    func toggleShuffle() {
        evalSink("window.__sinkExtension && window.__sinkExtension.toggleShuffle();")
        player.shuffle.toggle()
    }

    func toggleRepeat() {
        evalSink("window.__sinkExtension && window.__sinkExtension.toggleRepeat();")
        player.repeatEnabled.toggle()
    }

    func toggleVideoDock() {
        evalSink("window.__sinkExtension && window.__sinkExtension.toggleVideoDock();")
        player.videoOpen.toggle()
    }

    func seek(to seconds: Double) {
        let clamped = max(0, seconds)
        player.positionSec = clamped
        evalSink("window.__sinkExtension && window.__sinkExtension.seekTo(\(clamped));")
    }

    func playTrack(_ track: SinkTrack, in playlist: SinkPlaylist? = nil) {
        let queue = playlist?.trackIds.filter { library.tracks[$0]?.isPlayable == true } ?? [track.id]
        player.currentTrackId = track.id
        player.queue = queue
        player.orderedQueue = queue
        player.positionSec = 0
        player.isPlaying = track.isPlayable

        // Navigate Sink SPA to the playlist or library and trigger playback safely
        let wv = ensureSinkWebViewLoaded()
        let route = playlist.map { "/playlist/\($0.id)" } ?? "/library"
        let payloadJSON = Self.encodeJSArray([route, track.title])
        let js = """
        (function(args) {
          var route = args[0], title = args[1];
          if (window.__sinkExtension) window.__sinkExtension.openRoute(route);
          setTimeout(function() {
            var rows = document.querySelectorAll('[data-track-id], .track-row, li');
            for (var i = 0; i < rows.length; i++) {
              if ((rows[i].textContent || '').includes(title)) {
                var btn = rows[i].querySelector('button') || rows[i];
                btn.click();
                break;
              }
            }
          }, 350);
        })(\(payloadJSON));
        """
        wv.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    func loadDemoPlaylist() {
        let wv = ensureSinkWebViewLoaded()
        wv.evaluateJavaScript(
            "window.__sinkExtension && window.__sinkExtension.loadDemoLibrary();",
            in: nil,
            in: .page,
            completionHandler: nil
        )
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

        // Also trigger inside the embedded Sink SPA so localStorage stays synced
        let wv = ensureSinkWebViewLoaded()
        let encodedURL = Self.encodeJSArray([trimmed])
        wv.evaluateJavaScript(
            "window.__sinkExtension && window.__sinkExtension.triggerImportUrl(\(encodedURL)[0]);",
            in: nil,
            in: .page,
            completionHandler: nil
        )

        do {
            var job = try await startImportAPI(url: trimmed, playlistName: customPlaylistName)
            activeImportJob = job
            mergeImportJobIntoLocalLibrary(job)

            while job.status == "queued" || job.status == "running" {
                try await Task.sleep(nanoseconds: 150_000_000)
                job = try await stepImportAPI(jobId: job.id)
                activeImportJob = job
                mergeImportJobIntoLocalLibrary(job)
            }

            if job.status == "failed" {
                importError = job.error ?? "Не удалось завершить импорт"
            }
        } catch {
            importError = error.localizedDescription
        }

        isImporting = false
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

        let (data, response) = try await URLSession.shared.data(for: request)
        return try decodeImportResponse(data: data, response: response)
    }

    private func stepImportAPI(jobId: String) async throws -> SinkImportJob {
        let endpoint = settings.sinkBaseURL.appendingPathComponent("api/import/jobs/\(jobId)/step")
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        let (data, response) = try await URLSession.shared.data(for: request)
        return try decodeImportResponse(data: data, response: response)
    }

    private func decodeImportResponse(data: Data, response: URLResponse) throws -> SinkImportJob {
        struct Envelope: Decodable {
            let ok: Bool?
            let job: SinkImportJob?
            let error: String?
        }
        let decoded = try JSONDecoder().decode(Envelope.self, from: data)
        if let job = decoded.job, decoded.ok != false {
            return job
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        throw NSError(
            domain: "SinkImport",
            code: status,
            userInfo: [NSLocalizedDescriptionKey: decoded.error ?? "Сервер Синка вернул ошибку (\(status))"]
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
        wv.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    private static func encodeJSArray(_ strings: [String]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: strings),
              let json = String(data: data, encoding: .utf8)
        else { return "[]" }
        return json
    }

    private func seedOfflineFallbackIfNeeded() {
        guard library.playlists.isEmpty else { return }
        let t1 = SinkTrack(
            id: "demo-t1",
            title: "Утренний свет",
            artist: "Демо-артист",
            durationSec: 214,
            youtubeId: "M7lc1UVf-VE",
            youtubeTitle: "YouTube Sample",
            matchStatus: "matched",
            matchNote: "Пример",
            artworkUrl: nil,
            sourceUrl: nil,
            platform: "demo"
        )
        let t2 = SinkTrack(
            id: "demo-t2",
            title: "Тихая комната",
            artist: "Демо-артист",
            durationSec: 186,
            youtubeId: "aqz-KE-bpKQ",
            youtubeTitle: "YouTube Sample 2",
            matchStatus: "matched",
            matchNote: "Пример",
            artworkUrl: nil,
            sourceUrl: nil,
            platform: "demo"
        )
        let demoPl = SinkPlaylist(
            id: "pl-demo-focus",
            name: "Фокус (пример)",
            description: "Готовый набор, пока не импортирован ваш плейлист",
            trackIds: [t1.id, t2.id],
            createdAt: nil,
            sourceUrl: nil,
            platform: "demo"
        )
        library = SinkLibraryState(playlists: [demoPl], tracks: [t1.id: t1, t2.id: t2])
    }

    // MARK: - WKScriptMessageHandler
    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "sinkExtensionBridge",
              let dict = message.body as? [String: Any],
              (dict["type"] as? String) == "sinkState"
        else { return }

        guard let jsonData = try? JSONSerialization.data(withJSONObject: dict) else { return }

        struct BridgePayload: Decodable {
            let library: SinkLibraryState?
            let player: SinkPlayerState?
        }

        guard let parsed = try? JSONDecoder().decode(BridgePayload.self, from: jsonData) else { return }

        Task { @MainActor in
            self.isLoaded = true
            self.connectionStatus = "Синхронизировано с \(self.settings.sinkBaseURL.host ?? "Синк")"
            if let lib = parsed.library, (!lib.playlists.isEmpty || !lib.tracks.isEmpty) {
                self.library = lib
            }
            if let p = parsed.player {
                self.player = p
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
