import Combine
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

final class BrowserSettings: ObservableObject {
    private enum Keys {
        static let hasCompletedOnboarding = "sinkmac.hasCompletedOnboarding"
        static let searchEngine = "sinkmac.searchEngine"
        static let httpsFirstEnabled = "sinkmac.httpsFirstEnabled"
        static let trackerBlockingEnabled = "sinkmac.trackerBlockingEnabled"
        static let popupBlockingEnabled = "sinkmac.popupBlockingEnabled"
        static let defaultDesktopMode = "sinkmac.defaultDesktopMode"
        static let backgroundAudioEnabled = "sinkmac.backgroundAudioEnabled"
        static let spoofPageVisibility = "sinkmac.spoofPageVisibility"
        static let preventWebKitAutoPause = "sinkmac.preventWebKitAutoPause"
        static let protectPictureInPicture = "sinkmac.protectPictureInPicture"
        static let lockScreenNowPlayingBridge = "sinkmac.lockScreenNowPlayingBridge"
        static let preventAppNapForAudio = "sinkmac.preventAppNapForAudio"
        static let sinkExtensionEnabled = "sinkmac.sinkExtensionEnabled"
        static let sinkMiniPlayerVisible = "sinkmac.sinkMiniPlayerVisible"
        static let sinkAutoDetectMusicLinks = "sinkmac.sinkAutoDetectMusicLinks"
        static let sinkHostURL = "sinkmac.sinkHostURL"
    }

    static let legacyGrokHostFragments: [String] = [
        "apps.grok.bot",
        "apps.cursor.sh",
        "cursor.com",
    ]

    static func isBlockedLegacyRemoteHost(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let lower = trimmed.lowercased()
        let host = URL(string: lower)?.host ?? lower
        return legacyGrokHostFragments.contains { fragment in
            host == fragment || host.hasSuffix(".\(fragment)") || lower.contains(fragment)
        }
    }

    private let defaults: UserDefaults

    @Published var hasCompletedOnboarding: Bool {
        didSet { defaults.set(hasCompletedOnboarding, forKey: Keys.hasCompletedOnboarding) }
    }

    @Published var searchEngine: SearchEngine {
        didSet { defaults.set(searchEngine.rawValue, forKey: Keys.searchEngine) }
    }

    @Published var httpsFirstEnabled: Bool {
        didSet { defaults.set(httpsFirstEnabled, forKey: Keys.httpsFirstEnabled) }
    }

    @Published var trackerBlockingEnabled: Bool {
        didSet { defaults.set(trackerBlockingEnabled, forKey: Keys.trackerBlockingEnabled) }
    }

    @Published var blockPopups: Bool {
        didSet { defaults.set(blockPopups, forKey: Keys.popupBlockingEnabled) }
    }

    @Published var defaultDesktopMode: Bool {
        didSet { defaults.set(defaultDesktopMode, forKey: Keys.defaultDesktopMode) }
    }

    @Published var backgroundAudioEnabled: Bool {
        didSet { defaults.set(backgroundAudioEnabled, forKey: Keys.backgroundAudioEnabled) }
    }

    @Published var spoofPageVisibility: Bool {
        didSet { defaults.set(spoofPageVisibility, forKey: Keys.spoofPageVisibility) }
    }

    @Published var preventWebKitAutoPause: Bool {
        didSet { defaults.set(preventWebKitAutoPause, forKey: Keys.preventWebKitAutoPause) }
    }

    @Published var protectPictureInPicture: Bool {
        didSet { defaults.set(protectPictureInPicture, forKey: Keys.protectPictureInPicture) }
    }

    @Published var lockScreenNowPlayingBridge: Bool {
        didSet { defaults.set(lockScreenNowPlayingBridge, forKey: Keys.lockScreenNowPlayingBridge) }
    }

    @Published var preventAppNapForAudio: Bool {
        didSet { defaults.set(preventAppNapForAudio, forKey: Keys.preventAppNapForAudio) }
    }

    @Published var sinkExtensionEnabled: Bool {
        didSet { defaults.set(sinkExtensionEnabled, forKey: Keys.sinkExtensionEnabled) }
    }

    @Published var sinkMiniPlayerVisible: Bool {
        didSet { defaults.set(sinkMiniPlayerVisible, forKey: Keys.sinkMiniPlayerVisible) }
    }

    @Published var sinkAutoDetectMusicLinks: Bool {
        didSet { defaults.set(sinkAutoDetectMusicLinks, forKey: Keys.sinkAutoDetectMusicLinks) }
    }

    /// Empty string (default) uses the on-device embedded local Sink server (`http://127.0.0.1:<port>`).
    /// Setting a custom URL lets power users connect to their own self-hosted Sink backend.
    @Published var sinkHostURL: String {
        didSet {
            let trimmed = sinkHostURL.trimmingCharacters(in: .whitespacesAndNewlines)
            if Self.isBlockedLegacyRemoteHost(trimmed) {
                if sinkHostURL != "" {
                    sinkHostURL = ""
                }
                defaults.set("", forKey: Keys.sinkHostURL)
                return
            }
            defaults.set(trimmed, forKey: Keys.sinkHostURL)
        }
    }

    var isUsingEmbeddedLocalServer: Bool {
        let trimmed = sinkHostURL.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty || Self.isBlockedLegacyRemoteHost(trimmed)
    }

    var resolvedSinkBaseURL: URL {
        let trimmed = sinkHostURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty,
           !Self.isBlockedLegacyRemoteHost(trimmed),
           let custom = URL(string: trimmed),
           let scheme = custom.scheme?.lowercased(),
           scheme == "http" || scheme == "https",
           custom.host != nil {
            return custom
        }
        return SinkEmbeddedServer.shared.baseURL
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.hasCompletedOnboarding = defaults.bool(forKey: Keys.hasCompletedOnboarding)
        if let raw = defaults.string(forKey: Keys.searchEngine), let engine = SearchEngine(rawValue: raw) {
            self.searchEngine = engine
        } else {
            self.searchEngine = .yandex
        }
        self.httpsFirstEnabled = defaults.object(forKey: Keys.httpsFirstEnabled) as? Bool ?? true
        self.trackerBlockingEnabled = defaults.object(forKey: Keys.trackerBlockingEnabled) as? Bool ?? true
        self.blockPopups = defaults.object(forKey: Keys.popupBlockingEnabled) as? Bool ?? true
        self.defaultDesktopMode = defaults.object(forKey: Keys.defaultDesktopMode) as? Bool ?? true
        self.backgroundAudioEnabled = defaults.object(forKey: Keys.backgroundAudioEnabled) as? Bool ?? true
        self.spoofPageVisibility = defaults.object(forKey: Keys.spoofPageVisibility) as? Bool ?? true
        self.preventWebKitAutoPause = defaults.object(forKey: Keys.preventWebKitAutoPause) as? Bool ?? true
        self.protectPictureInPicture = defaults.object(forKey: Keys.protectPictureInPicture) as? Bool ?? true
        self.lockScreenNowPlayingBridge = defaults.object(forKey: Keys.lockScreenNowPlayingBridge) as? Bool ?? true
        self.preventAppNapForAudio = defaults.object(forKey: Keys.preventAppNapForAudio) as? Bool ?? true
        self.sinkExtensionEnabled = defaults.object(forKey: Keys.sinkExtensionEnabled) as? Bool ?? true
        self.sinkMiniPlayerVisible = defaults.object(forKey: Keys.sinkMiniPlayerVisible) as? Bool ?? true
        self.sinkAutoDetectMusicLinks = defaults.object(forKey: Keys.sinkAutoDetectMusicLinks) as? Bool ?? true

        let storedHost = defaults.string(forKey: Keys.sinkHostURL) ?? ""
        if Self.isBlockedLegacyRemoteHost(storedHost) {
            self.sinkHostURL = ""
            defaults.set("", forKey: Keys.sinkHostURL)
        } else {
            self.sinkHostURL = storedHost
        }
    }
}
