import Foundation

enum SinkSourcePlatform: String, Codable, Sendable {
    case spotify
    case yandex
    case youtube
}

enum SinkParsedSource: Sendable {
    case spotify(kind: SpotifyKind, id: String, url: String)
    case yandex(albumId: String, trackId: String, url: String)
    case youtube(kind: YouTubeKind, id: String, url: String)

    enum SpotifyKind: String, Sendable {
        case track, playlist, album
    }

    enum YouTubeKind: String, Sendable {
        case playlist, video
    }

    var platform: SinkSourcePlatform {
        switch self {
        case .spotify: return .spotify
        case .yandex: return .yandex
        case .youtube: return .youtube
        }
    }

    var canonicalURL: String {
        switch self {
        case .spotify(_, _, let url): return url
        case .yandex(_, _, let url): return url
        case .youtube(_, _, let url): return url
        }
    }

    var jsonDictionary: [String: Any] {
        switch self {
        case .spotify(let kind, let id, let url):
            return ["platform": "spotify", "kind": kind.rawValue, "id": id, "url": url]
        case .yandex(let albumId, let trackId, let url):
            return ["platform": "yandex", "kind": "track", "albumId": albumId, "trackId": trackId, "url": url]
        case .youtube(let kind, let id, let url):
            return ["platform": "youtube", "kind": kind.rawValue, "id": id, "url": url]
        }
    }
}

struct SinkServerError: LocalizedError, Sendable {
    let message: String
    var errorDescription: String? { message }
}

/// Pure-Swift port of `server/parseUrl.ts`.
enum SinkURLParser {
    private static let spotifyHosts: Set<String> = [
        "open.spotify.com", "spotify.link", "www.spotify.com", "spotify.app.link"
    ]
    private static let yandexHosts: Set<String> = [
        "music.yandex.ru", "music.yandex.com", "music.yandex.by", "music.yandex.kz"
    ]
    private static let youtubeHosts: Set<String> = [
        "www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"
    ]

    private static let browserUA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"

    static func cleanURL(_ raw: String) throws -> URL {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw SinkServerError(message: "Вставь ссылку.")
        }
        let lower = trimmed.lowercased()
        let withProto = (lower.hasPrefix("http://") || lower.hasPrefix("https://")) ? trimmed : "https://\(trimmed)"
        guard let url = URL(string: withProto),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              url.host != nil
        else {
            throw SinkServerError(message: "Это не похоже на ссылку. Нужен адрес Spotify, Яндекс Музыки или YouTube.")
        }
        return url
    }

    /// Follow Spotify share short-links (`spotify.link` / `spotify.app.link`) to `open.spotify.com`.
    static func resolveSourceURL(_ raw: String) async throws -> String {
        let url = try cleanURL(raw)
        let host = (url.host ?? "").lowercased()
        if !host.contains("spotify.link") && host != "spotify.app.link" {
            return url.absoluteString
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue(browserUA, forHTTPHeaderField: "User-Agent")
        request.setValue("text/html", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 12

        if let (_, response) = try? await URLSession.shared.data(for: request),
           let finalURL = response.url?.absoluteString,
           finalURL.lowercased().contains("spotify.com") {
            return finalURL
        }

        throw SinkServerError(
            message: "Не удалось раскрыть короткую ссылку Spotify. Открой её в браузере и скопируй полный адрес."
        )
    }

    static func parseSourceURL(_ raw: String) throws -> SinkParsedSource {
        let url = try cleanURL(raw)
        let hostFull = (url.host ?? "").lowercased()
        let host = hostFull.hasPrefix("www.") ? String(hostFull.dropFirst(4)) : hostFull

        // 1. Spotify
        if spotifyHosts.contains(hostFull) ||
            host == "open.spotify.com" ||
            host.hasSuffix("spotify.com") ||
            host.contains("spotify.link") {
            if host.contains("spotify.link") || hostFull == "spotify.app.link" {
                throw SinkServerError(message: "Короткую ссылку Spotify нужно раскрыть — попробуй ещё раз.")
            }

            let cleanedPath = url.path.replacingOccurrences(
                of: #"/intl-[a-z]{2}/"#,
                with: "/",
                options: [.regularExpression, .caseInsensitive]
            )
            if let match = firstRegexMatch(
                pattern: #"/(track|playlist|album)/([a-zA-Z0-9]{10,32})"#,
                in: cleanedPath
            ),
               let kind = SinkParsedSource.SpotifyKind(rawValue: match[1]) {
                let id = match[2]
                return .spotify(kind: kind, id: id, url: "https://open.spotify.com/\(kind.rawValue)/\(id)")
            }
            throw SinkServerError(message: "Нужна ссылка на трек, альбом или плейлист Spotify.")
        }

        // 2. Yandex Music
        if yandexHosts.contains(hostFull) || host.hasPrefix("music.yandex.") {
            guard let match = firstRegexMatch(pattern: #"/album/(\d+)/track/(\d+)"#, in: url.path) else {
                throw SinkServerError(
                    message: "Для Яндекс Музыки нужна ссылка на трек вида music.yandex.ru/album/…/track/…"
                )
            }
            let albumId = match[1]
            let trackId = match[2]
            if albumId.count < 4 || trackId.count < 4 || (Int(albumId) ?? 0) < 1000 || (Int(trackId) ?? 0) < 1000 {
                throw SinkServerError(
                    message: "Ссылка Яндекс Музыки выглядит некорректной. Проверь, что скопировал публичный трек."
                )
            }
            return .yandex(
                albumId: albumId,
                trackId: trackId,
                url: "https://music.yandex.ru/album/\(albumId)/track/\(trackId)"
            )
        }

        // 3. YouTube
        if youtubeHosts.contains(hostFull) || host.hasSuffix("youtube.com") || host == "youtu.be" {
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            if let list = comps?.queryItems?.first(where: { $0.name == "list" })?.value,
               isYouTubePlaylistId(list) {
                return .youtube(kind: .playlist, id: list, url: "https://www.youtube.com/playlist?list=\(list)")
            }

            if let videoId = extractYouTubeVideoId(url: url, comps: comps) {
                if videoId == "dQw4w9WgXcQ" {
                    throw SinkServerError(message: "Это служебная ссылка-заглушка. Вставь настоящий трек или плейлист.")
                }
                return .youtube(kind: .video, id: videoId, url: "https://www.youtube.com/watch?v=\(videoId)")
            }

            throw SinkServerError(message: "Для YouTube нужна ссылка на видео (watch/youtu.be) или плейлист (list=…).")
        }

        throw SinkServerError(message: "Поддерживаются ссылки Spotify, Яндекс Музыки и YouTube (трек или плейлист).")
    }

    private static func isYouTubePlaylistId(_ list: String) -> Bool {
        guard list.count >= 10, !list.hasPrefix("RD"), list != "WL", list != "LL" else { return false }
        return list.range(of: #"^[\w-]{10,}$"#, options: .regularExpression) != nil
    }

    private static func extractYouTubeVideoId(url: URL, comps: URLComponents?) -> String? {
        let host = (url.host ?? "").lowercased()
        if host == "youtu.be" {
            let seg = url.pathComponents.filter { $0 != "/" }.first ?? ""
            return isYouTubeVideoId(seg) ? seg : nil
        }
        if let v = comps?.queryItems?.first(where: { $0.name == "v" })?.value, isYouTubeVideoId(v) {
            return v
        }
        if let match = firstRegexMatch(pattern: #"/(?:shorts|embed|live|v)/([\w-]{11})"#, in: url.path) {
            return match[1]
        }
        return nil
    }

    private static func isYouTubeVideoId(_ id: String) -> Bool {
        id.range(of: #"^[\w-]{11}$"#, options: .regularExpression) != nil
    }

    private static func firstRegexMatch(pattern: String, in text: String) -> [String]? {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        guard let match = regex.firstMatch(in: text, range: range) else { return nil }
        var groups: [String] = []
        for idx in 0..<match.numberOfRanges {
            if let r = Range(match.range(at: idx), in: text) {
                groups.append(String(text[r]))
            } else {
                groups.append("")
            }
        }
        return groups
    }
}
