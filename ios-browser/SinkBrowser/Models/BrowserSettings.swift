import Foundation

enum SearchEngine: String, CaseIterable, Identifiable, Codable {
    case yandex
    case google
    case duckduckgo

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .yandex: return "Яндекс"
        case .google: return "Google"
        case .duckduckgo: return "DuckDuckGo"
        }
    }

    func searchURL(for query: String) -> URL? {
        let encoded = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? query
        switch self {
        case .yandex:
            return URL(string: "https://ya.ru/search/?text=\(encoded)")
        case .google:
            return URL(string: "https://www.google.com/search?q=\(encoded)")
        case .duckduckgo:
            return URL(string: "https://duckduckgo.com/?q=\(encoded)")
        }
    }
}

@MainActor
final class BrowserSettings: ObservableObject {
    private let defaults = UserDefaults.standard

    // MARK: - Media Backgrounding (Brave-class)
    @Published var backgroundAudioEnabled: Bool {
        didSet { defaults.set(backgroundAudioEnabled, forKey: Keys.backgroundAudioEnabled) }
    }
    @Published var spoofVisibilityAllFrames: Bool {
        didSet { defaults.set(spoofVisibilityAllFrames, forKey: Keys.spoofVisibilityAllFrames) }
    }
    @Published var preventWebKitAutoPause: Bool {
        didSet { defaults.set(preventWebKitAutoPause, forKey: Keys.preventWebKitAutoPause) }
    }
    @Published var protectPictureInPicture: Bool {
        didSet { defaults.set(protectPictureInPicture, forKey: Keys.protectPictureInPicture) }
    }
    @Published var lockScreenNowPlayingEnabled: Bool {
        didSet { defaults.set(lockScreenNowPlayingEnabled, forKey: Keys.lockScreenNowPlayingEnabled) }
    }
    @Published var backgroundResumeGuard250ms: Bool {
        didSet { defaults.set(backgroundResumeGuard250ms, forKey: Keys.backgroundResumeGuard250ms) }
    }

    // MARK: - Sink Extension
    @Published var useEmbeddedSinkServer: Bool {
        didSet { defaults.set(useEmbeddedSinkServer, forKey: Keys.useEmbeddedSinkServer) }
    }
    @Published var sinkBaseURLString: String {
        didSet { defaults.set(sinkBaseURLString, forKey: Keys.sinkBaseURLString) }
    }
    @Published var detectMusicLinksInOmnibar: Bool {
        didSet { defaults.set(detectMusicLinksInOmnibar, forKey: Keys.detectMusicLinksInOmnibar) }
    }
    @Published var showFloatingSinkMiniPlayer: Bool {
        didSet { defaults.set(showFloatingSinkMiniPlayer, forKey: Keys.showFloatingSinkMiniPlayer) }
    }

    // MARK: - Browser & Privacy
    @Published var httpsFirstEnabled: Bool {
        didSet { defaults.set(httpsFirstEnabled, forKey: Keys.httpsFirstEnabled) }
    }
    @Published var trackerBlockingEnabled: Bool {
        didSet { defaults.set(trackerBlockingEnabled, forKey: Keys.trackerBlockingEnabled) }
    }
    @Published var blockPopups: Bool {
        didSet { defaults.set(blockPopups, forKey: Keys.blockPopups) }
    }
    @Published var defaultDesktopMode: Bool {
        didSet { defaults.set(defaultDesktopMode, forKey: Keys.defaultDesktopMode) }
    }
    @Published var searchEngine: SearchEngine {
        didSet { defaults.set(searchEngine.rawValue, forKey: Keys.searchEngine) }
    }
    @Published var hasCompletedOnboarding: Bool {
        didSet { defaults.set(hasCompletedOnboarding, forKey: Keys.hasCompletedOnboarding) }
    }

    // MARK: - Privacy Counters
    @Published var blockedTrackersCount: Int {
        didSet { defaults.set(blockedTrackersCount, forKey: Keys.blockedTrackersCount) }
    }
    @Published var httpsUpgradesCount: Int {
        didSet { defaults.set(httpsUpgradesCount, forKey: Keys.httpsUpgradesCount) }
    }

    nonisolated static func isBlockedLegacyRemoteHost(_ raw: String) -> Bool {
        let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !lower.isEmpty else { return false }
        return lower.contains("sink.apps.grok.bot")
            || lower.contains("apps.grok.bot")
            || lower.contains(".grok.bot")
    }

    var sinkBaseURL: URL {
        if useEmbeddedSinkServer {
            return SinkEmbeddedServer.shared.baseURL
        }
        let trimmed = sinkBaseURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        if !Self.isBlockedLegacyRemoteHost(trimmed),
           let url = URL(string: trimmed),
           url.scheme?.hasPrefix("http") == true {
            return url
        }
        return SinkEmbeddedServer.shared.baseURL
    }

    var mediaScriptConfigDictionary: [String: Bool] {
        [
            "enabled": backgroundAudioEnabled,
            "spoofVisibility": spoofVisibilityAllFrames,
            "preventWebKitPause": preventWebKitAutoPause,
            "protectPiP": protectPictureInPicture,
            "bridgeNowPlaying": lockScreenNowPlayingEnabled,
        ]
    }

    init() {
        defaults.register(defaults: [
            Keys.backgroundAudioEnabled: true,
            Keys.spoofVisibilityAllFrames: true,
            Keys.preventWebKitAutoPause: true,
            Keys.protectPictureInPicture: true,
            Keys.lockScreenNowPlayingEnabled: true,
            Keys.backgroundResumeGuard250ms: true,
            Keys.useEmbeddedSinkServer: true,
            Keys.sinkBaseURLString: "",
            Keys.detectMusicLinksInOmnibar: true,
            Keys.showFloatingSinkMiniPlayer: true,
            Keys.httpsFirstEnabled: true,
            Keys.trackerBlockingEnabled: true,
            Keys.blockPopups: true,
            Keys.defaultDesktopMode: false,
            Keys.searchEngine: SearchEngine.yandex.rawValue,
            Keys.hasCompletedOnboarding: false,
            Keys.blockedTrackersCount: 0,
            Keys.httpsUpgradesCount: 0,
        ])

        backgroundAudioEnabled = defaults.bool(forKey: Keys.backgroundAudioEnabled)
        spoofVisibilityAllFrames = defaults.bool(forKey: Keys.spoofVisibilityAllFrames)
        preventWebKitAutoPause = defaults.bool(forKey: Keys.preventWebKitAutoPause)
        protectPictureInPicture = defaults.bool(forKey: Keys.protectPictureInPicture)
        lockScreenNowPlayingEnabled = defaults.bool(forKey: Keys.lockScreenNowPlayingEnabled)
        backgroundResumeGuard250ms = defaults.bool(forKey: Keys.backgroundResumeGuard250ms)

        let savedURL = defaults.string(forKey: Keys.sinkBaseURLString) ?? ""
        let trimmedSavedURL = savedURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if Self.isBlockedLegacyRemoteHost(trimmedSavedURL) {
            // Migrate legacy geo-blocked Grok Cloud App URL to built-in local server
            useEmbeddedSinkServer = true
            sinkBaseURLString = ""
            defaults.set(true, forKey: Keys.useEmbeddedSinkServer)
            defaults.set("", forKey: Keys.sinkBaseURLString)
        } else if !defaults.bool(forKey: Keys.useEmbeddedSinkServer) && trimmedSavedURL.isEmpty {
            // Never allow an empty external URL to bypass the embedded local server
            useEmbeddedSinkServer = true
            sinkBaseURLString = ""
            defaults.set(true, forKey: Keys.useEmbeddedSinkServer)
        } else {
            useEmbeddedSinkServer = defaults.bool(forKey: Keys.useEmbeddedSinkServer)
            sinkBaseURLString = trimmedSavedURL
        }
        detectMusicLinksInOmnibar = defaults.bool(forKey: Keys.detectMusicLinksInOmnibar)
        showFloatingSinkMiniPlayer = defaults.bool(forKey: Keys.showFloatingSinkMiniPlayer)
        httpsFirstEnabled = defaults.bool(forKey: Keys.httpsFirstEnabled)
        trackerBlockingEnabled = defaults.bool(forKey: Keys.trackerBlockingEnabled)
        blockPopups = defaults.bool(forKey: Keys.blockPopups)
        defaultDesktopMode = defaults.bool(forKey: Keys.defaultDesktopMode)
        searchEngine = SearchEngine(rawValue: defaults.string(forKey: Keys.searchEngine) ?? "") ?? .yandex
        hasCompletedOnboarding = defaults.bool(forKey: Keys.hasCompletedOnboarding)
        blockedTrackersCount = defaults.integer(forKey: Keys.blockedTrackersCount)
        httpsUpgradesCount = defaults.integer(forKey: Keys.httpsUpgradesCount)
    }

    private enum Keys {
        static let backgroundAudioEnabled = "settings.backgroundAudioEnabled"
        static let spoofVisibilityAllFrames = "settings.spoofVisibilityAllFrames"
        static let preventWebKitAutoPause = "settings.preventWebKitAutoPause"
        static let protectPictureInPicture = "settings.protectPictureInPicture"
        static let lockScreenNowPlayingEnabled = "settings.lockScreenNowPlayingEnabled"
        static let backgroundResumeGuard250ms = "settings.backgroundResumeGuard250ms"
        static let useEmbeddedSinkServer = "settings.useEmbeddedSinkServer"
        static let sinkBaseURLString = "settings.sinkBaseURLString"
        static let detectMusicLinksInOmnibar = "settings.detectMusicLinksInOmnibar"
        static let showFloatingSinkMiniPlayer = "settings.showFloatingSinkMiniPlayer"
        static let httpsFirstEnabled = "settings.httpsFirstEnabled"
        static let trackerBlockingEnabled = "settings.trackerBlockingEnabled"
        static let blockPopups = "settings.blockPopups"
        static let defaultDesktopMode = "settings.defaultDesktopMode"
        static let searchEngine = "settings.searchEngine"
        static let hasCompletedOnboarding = "settings.hasCompletedOnboarding"
        static let blockedTrackersCount = "stats.blockedTrackersCount"
        static let httpsUpgradesCount = "stats.httpsUpgradesCount"
    }
}
