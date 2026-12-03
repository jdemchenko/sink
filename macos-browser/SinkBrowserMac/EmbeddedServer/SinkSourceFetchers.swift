import Foundation

struct SinkSourceTrack: Codable, Sendable {
    let sourceId: String
    var title: String
    var artist: String
    var durationMs: Int?
    var artworkUrl: String?
    var sourceUrl: String?
}

struct SinkMatchedTrack: Codable, Sendable {
    let id: String
    let title: String
    let artist: String
    let durationSec: Int
    let artworkUrl: String?
    let sourceUrl: String?
    let platform: SinkSourcePlatform
    let externalId: String
    let youtubeVideoId: String?
    let youtubeTitle: String?
    let matchStatus: String // "matched" | "unmatched" | "embed_unavailable"
    let matchNote: String
}

struct SinkCollectionResult: Sendable {
    let platform: SinkSourcePlatform
    let title: String
    let tracks: [SinkSourceTrack]
    let sourceUrl: String
    let truncatedFrom: Int?
    let embedCapped: Bool
}

struct SinkYouTubeSearchHit: Sendable {
    let videoId: String
    let title: String
    let channel: String
    let lengthText: String?
}

/// Pure-Swift port of `server/spotify.ts`, `server/yandex.ts`, `server/youtube.ts`, and `server/match.ts`.
enum SinkSourceFetchers {
    private static let browserUA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    private static let playlistHardCap = 1000
    private static let base62Alphabet = Array("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ")

    private static let ytContext: [String: Any] = [
        "client": [
            "clientName": "WEB",
            "clientVersion": "2.20241126.01.00",
            "hl": "en",
            "gl": "US",
        ]
    ]

    private static let ytEmbedContext: [String: Any] = [
        "client": [
            "clientName": "WEB_EMBEDDED_PLAYER",
            "clientVersion": "1.20241126.01.00",
            "hl": "en",
            "gl": "US",
        ]
    ]

    struct YouTubeVideoInspection: Sendable {
        let videoId: String
        let title: String?
        let author: String?
        let durationMs: Int?
        let playableInEmbed: Bool
        let playabilityStatus: String?
        let isAgeRestricted: Bool
        let reason: String?
    }

    struct YouTubeEmbedAlternative: Sendable {
        let youtubeVideoId: String
        let youtubeTitle: String
        let durationSec: Int
        let artworkUrl: String
    }

    // MARK: - Unified Entry Point

    static func loadSourceTracks(url rawURL: String) async throws -> SinkCollectionResult {
        let resolved = try await SinkURLParser.resolveSourceURL(rawURL)
        let parsed = try SinkURLParser.parseSourceURL(resolved)

        switch parsed {
        case .spotify(let kind, let id, let canonical):
            let sp = try await fetchSpotifyCollection(kind: kind, id: id)
            return SinkCollectionResult(
                platform: .spotify,
                title: sp.title,
                tracks: sp.tracks,
                sourceUrl: canonical,
                truncatedFrom: sp.truncatedFrom,
                embedCapped: sp.embedCapped
            )
        case .yandex(let albumId, let trackId, let canonical):
            let ya = try await fetchYandexTrack(albumId: albumId, trackId: trackId)
            return SinkCollectionResult(
                platform: .yandex,
                title: ya.title,
                tracks: ya.tracks,
                sourceUrl: canonical,
                truncatedFrom: nil,
                embedCapped: false
            )
        case .youtube(let kind, let id, let canonical):
            if kind == .video {
                let yt = try await fetchYouTubeVideo(videoId: id)
                return SinkCollectionResult(
                    platform: .youtube,
                    title: yt.title,
                    tracks: yt.tracks,
                    sourceUrl: canonical,
                    truncatedFrom: nil,
                    embedCapped: false
                )
            } else {
                let yt = try await fetchYouTubePlaylist(playlistId: id)
                return SinkCollectionResult(
                    platform: .youtube,
                    title: yt.title,
                    tracks: yt.tracks,
                    sourceUrl: canonical,
                    truncatedFrom: nil,
                    embedCapped: false
                )
            }
        }
    }

    // MARK: - Spotify

    static func spotifyIdToGid(_ id: String) throws -> String {
        // 128-bit Base62 -> 16 bytes big-endian -> 32 lowercase hex chars
        var bytes = [UInt8](repeating: 0, count: 16)
        for ch in id {
            guard let digit = base62Alphabet.firstIndex(of: ch) else {
                throw SinkServerError(message: "Некорректный Spotify id")
            }
            var carry = digit
            for idx in stride(from: 15, through: 0, by: -1) {
                let val = Int(bytes[idx]) * 62 + carry
                bytes[idx] = UInt8(val & 0xFF)
                carry = val >> 8
            }
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    private static func fetchSpotifyEmbedData(kind: String, id: String) async throws -> [String: Any] {
        guard let url = URL(string: "https://open.spotify.com/embed/\(kind)/\(id)") else {
            throw SinkServerError(message: "Некорректная ссылка Spotify.")
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 15
        req.setValue(browserUA, forHTTPHeaderField: "User-Agent")
        req.setValue("en-US,en;q=0.9", forHTTPHeaderField: "Accept-Language")
        req.setValue("text/html", forHTTPHeaderField: "Accept")

        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status), let html = String(data: data, encoding: .utf8) else {
            throw SinkServerError(message: "Spotify ответил \(status). Попробуй другую публичную ссылку.")
        }
        guard let nextJSON = extractScriptJSON(html: html, id: "__NEXT_DATA__"),
              let jsonData = nextJSON.data(using: .utf8),
              let parsed = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any]
        else {
            throw SinkServerError(message: "Не удалось прочитать страницу Spotify.")
        }
        return parsed
    }

    private static func extractScriptJSON(html: String, id: String) -> String? {
        guard let regex = try? NSRegularExpression(
            pattern: #"<script id=""# + NSRegularExpression.escapedPattern(for: id) + #""[^>]*>(.*?)</script>"#,
            options: [.dotMatchesLineSeparators]
        ) else { return nil }
        let range = NSRange(html.startIndex..<html.endIndex, in: html)
        guard let match = regex.firstMatch(in: html, range: range),
              match.numberOfRanges > 1,
              let r = Range(match.range(at: 1), in: html)
        else { return nil }
        return String(html[r])
    }

    private static func extractSpotifyEntity(from nextData: [String: Any]) throws -> [String: Any] {
        guard let props = nextData["props"] as? [String: Any],
              let pageProps = props["pageProps"] as? [String: Any],
              let state = pageProps["state"] as? [String: Any],
              let data = state["data"] as? [String: Any],
              let entity = data["entity"] as? [String: Any]
        else {
            throw SinkServerError(message: "Spotify не отдал данные о релизе. Ссылка должна быть публичной.")
        }
        return entity
    }

    private static func extractSpotifyEmbedToken(from nextData: [String: Any]) -> String? {
        guard let props = nextData["props"] as? [String: Any],
              let pageProps = props["pageProps"] as? [String: Any],
              let state = pageProps["state"] as? [String: Any],
              let settings = state["settings"] as? [String: Any],
              let session = settings["session"] as? [String: Any],
              let token = session["accessToken"] as? String,
              token.count > 20
        else { return nil }
        return token
    }

    private static func extractSpotifyArtwork(from entity: [String: Any]) -> String? {
        if let coverArt = entity["coverArt"] as? [String: Any],
           let sources = coverArt["sources"] as? [[String: Any]],
           let last = sources.last?["url"] as? String {
            return last
        }
        if let visual = entity["visualIdentity"] as? [String: Any],
           let images = visual["image"] as? [[String: Any]],
           let last = images.last?["url"] as? String {
            return last
        }
        return nil
    }

    private static func spclientJSON(urlString: String, token: String) async throws -> [String: Any] {
        guard let url = URL(string: urlString) else {
            throw SinkServerError(message: "Некорректный адрес Spotify spclient")
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 12
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("WebPlayer", forHTTPHeaderField: "app-platform")
        req.setValue(browserUA, forHTTPHeaderField: "User-Agent")

        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status),
              let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else {
            throw SinkServerError(message: "Spotify spclient \(status)")
        }
        return parsed
    }

    private static func resolveAnonymousSpotifyToken(embedData: [String: Any]? = nil) async -> String? {
        if let embedData, let token = extractSpotifyEmbedToken(from: embedData) {
            return token
        }
        if let data = try? await fetchSpotifyEmbedData(kind: "playlist", id: "37i9dQZF1DXcBWIGoYBM5M") {
            return extractSpotifyEmbedToken(from: data)
        }
        return nil
    }

    private static func fetchSpotifyCollection(
        kind: SinkParsedSource.SpotifyKind,
        id: String
    ) async throws -> (title: String, tracks: [SinkSourceTrack], truncatedFrom: Int?, embedCapped: Bool) {
        let nextData = try await fetchSpotifyEmbedData(kind: kind.rawValue, id: id)
        let entity = try extractSpotifyEntity(from: nextData)
        let collectionTitle = (entity["name"] as? String) ?? (entity["title"] as? String) ?? "Импорт Spotify"
        let art = extractSpotifyArtwork(from: entity)

        if kind == .track {
            let artistNames: String = {
                if let artists = entity["artists"] as? [[String: Any]] {
                    let joined = artists.compactMap { $0["name"] as? String }.filter { !$0.isEmpty }.joined(separator: ", ")
                    if !joined.isEmpty { return joined }
                }
                if let subtitle = entity["subtitle"] as? String, !subtitle.isEmpty {
                    return subtitle
                }
                return "Неизвестный артист"
            }()

            let track = SinkSourceTrack(
                sourceId: id,
                title: (entity["name"] as? String) ?? (entity["title"] as? String) ?? "Без названия",
                artist: artistNames,
                durationMs: entity["duration"] as? Int,
                artworkUrl: art,
                sourceUrl: "https://open.spotify.com/track/\(id)"
            )
            return (collectionTitle, [track], nil, false)
        }

        // For playlists, try spclient full track list first (bypasses 100-track embed cap)
        if kind == .playlist, let token = extractSpotifyEmbedToken(from: nextData) {
            if let playlistObj = try? await spclientJSON(
                urlString: "https://spclient.wg.spotify.com/playlist/v2/playlist/\(id)?market=from_token",
                token: token
            ) {
                let totalLen = (playlistObj["length"] as? Int) ?? 0
                let attrs = playlistObj["attributes"] as? [String: Any]
                let contents = playlistObj["contents"] as? [String: Any]
                let items = (contents?["items"] as? [[String: Any]]) ?? []
                let ids: [String] = items.compactMap { item in
                    guard let uri = item["uri"] as? String, uri.hasPrefix("spotify:track:") else { return nil }
                    return uri.components(separatedBy: ":").last
                }
                if !ids.isEmpty {
                    let cappedIds = Array(ids.prefix(playlistHardCap))
                    let tracks = cappedIds.map { tid in
                        SinkSourceTrack(
                            sourceId: tid,
                            title: "",
                            artist: "",
                            durationMs: nil,
                            artworkUrl: nil,
                            sourceUrl: "https://open.spotify.com/track/\(tid)"
                        )
                    }
                    let title = (attrs?["name"] as? String) ?? collectionTitle
                    let truncated = totalLen > tracks.count ? totalLen : nil
                    return (title, tracks, truncated, false)
                }
            }
        }

        // Embed trackList fallback (albums share release cover; playlists leave per-track cover for enrichment)
        let list = (entity["trackList"] as? [[String: Any]]) ?? []
        let sharedArt = (kind == .album) ? art : nil
        let tracks: [SinkSourceTrack] = list.compactMap { item in
            guard let uri = item["uri"] as? String,
                  let tid = uri.components(separatedBy: ":").last,
                  !tid.isEmpty,
                  let title = item["title"] as? String,
                  !title.isEmpty
            else { return nil }
            let subtitle = ((item["subtitle"] as? String) ?? "Неизвестный артист")
                .replacingOccurrences(of: "\u{00a0}", with: " ")
            return SinkSourceTrack(
                sourceId: tid,
                title: title,
                artist: subtitle,
                durationMs: item["duration"] as? Int,
                artworkUrl: sharedArt,
                sourceUrl: "https://open.spotify.com/track/\(tid)"
            )
        }

        guard !tracks.isEmpty else {
            throw SinkServerError(message: "В этом плейлисте/альбоме Spotify нет доступных треков.")
        }
        return (collectionTitle, tracks, nil, kind == .playlist && tracks.count >= 100)
    }

    static func enrichSpotifyTracks(_ tracks: [SinkSourceTrack]) async -> [SinkSourceTrack] {
        let needsEnrich: (SinkSourceTrack) -> Bool = { t in
            t.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || t.artworkUrl == nil
        }
        let pending = tracks.filter(needsEnrich)
        guard !pending.isEmpty else { return tracks }
        guard let token = await resolveAnonymousSpotifyToken() else {
            return tracks.map { t in
                SinkSourceTrack(
                    sourceId: t.sourceId,
                    title: t.title.isEmpty ? "Без названия" : t.title,
                    artist: t.artist.isEmpty ? "Неизвестный артист" : t.artist,
                    durationMs: t.durationMs,
                    artworkUrl: t.artworkUrl,
                    sourceUrl: t.sourceUrl
                )
            }
        }

        var enrichedById: [String: SinkSourceTrack] = [:]
        await withTaskGroup(of: SinkSourceTrack?.self) { group in
            for t in pending {
                group.addTask {
                    await fetchSpotifyTrackMeta(trackId: t.sourceId, token: token)
                }
            }
            for await result in group {
                if let hit = result {
                    enrichedById[hit.sourceId] = hit
                }
            }
        }

        return tracks.map { t in
            guard needsEnrich(t) else { return t }
            if let hit = enrichedById[t.sourceId] {
                return SinkSourceTrack(
                    sourceId: t.sourceId,
                    title: !hit.title.isEmpty ? hit.title : (t.title.isEmpty ? "Без названия" : t.title),
                    artist: !hit.artist.isEmpty ? hit.artist : (t.artist.isEmpty ? "Неизвестный артист" : t.artist),
                    durationMs: hit.durationMs ?? t.durationMs,
                    artworkUrl: hit.artworkUrl ?? t.artworkUrl,
                    sourceUrl: hit.sourceUrl ?? t.sourceUrl
                )
            }
            return SinkSourceTrack(
                sourceId: t.sourceId,
                title: t.title.isEmpty ? "Без названия" : t.title,
                artist: t.artist.isEmpty ? "Неизвестный артист" : t.artist,
                durationMs: t.durationMs,
                artworkUrl: t.artworkUrl,
                sourceUrl: t.sourceUrl
            )
        }
    }

    private static func fetchSpotifyTrackMeta(trackId: String, token: String) async -> SinkSourceTrack? {
        guard let gid = try? spotifyIdToGid(trackId),
              let meta = try? await spclientJSON(
                urlString: "https://spclient.wg.spotify.com/metadata/4/track/\(gid)",
                token: token
              ),
              let name = meta["name"] as? String,
              !name.isEmpty
        else { return nil }

        let album = meta["album"] as? [String: Any]
        let artistsList = (meta["artist"] as? [[String: Any]]) ?? (album?["artist"] as? [[String: Any]]) ?? []
        let artists = artistsList.compactMap { $0["name"] as? String }.filter { !$0.isEmpty }.joined(separator: ", ")

        var coverURL: String?
        if let coverGroup = album?["cover_group"] as? [String: Any],
           let images = coverGroup["image"] as? [[String: Any]] {
            let preferred = images.first(where: { ($0["size"] as? String) == "LARGE" })
                ?? images.first(where: { ($0["size"] as? String) == "DEFAULT" })
                ?? images.first
            if let fileId = preferred?["file_id"] as? String, !fileId.isEmpty {
                coverURL = "https://i.scdn.co/image/\(fileId)"
            }
        }

        return SinkSourceTrack(
            sourceId: trackId,
            title: name,
            artist: artists.isEmpty ? "Неизвестный артист" : artists,
            durationMs: meta["duration"] as? Int,
            artworkUrl: coverURL,
            sourceUrl: "https://open.spotify.com/track/\(trackId)"
        )
    }

    // MARK: - Yandex Music

    private static func fetchYandexTrack(
        albumId: String,
        trackId: String
    ) async throws -> (title: String, tracks: [SinkSourceTrack]) {
        let sourceURL = "https://music.yandex.ru/album/\(albumId)/track/\(trackId)"

        // Attempt 1: Yandex Music API with Android client header
        if let apiURL = URL(string: "https://api.music.yandex.net/tracks/\(trackId)") {
            var req = URLRequest(url: apiURL)
            req.timeoutInterval = 12
            req.setValue(browserUA, forHTTPHeaderField: "User-Agent")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("YandexMusicAndroid/2402320", forHTTPHeaderField: "x-yandex-music-client")

            if let (data, response) = try? await URLSession.shared.data(for: req),
               let http = response as? HTTPURLResponse,
               (200..<300).contains(http.statusCode),
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let trackObj: [String: Any]? = {
                    if let arr = json["result"] as? [[String: Any]] { return arr.first }
                    return json["result"] as? [String: Any]
                }()
                if let trackObj, let title = trackObj["title"] as? String, !title.isEmpty {
                    let artistsArr = (trackObj["artists"] as? [[String: Any]]) ?? []
                    let artists = artistsArr.compactMap { $0["name"] as? String }.filter { !$0.isEmpty }.joined(separator: ", ")
                    let cover: String? = (trackObj["coverUri"] as? String).map {
                        "https://\($0.replacingOccurrences(of: "%%", with: "400x400"))"
                    }
                    let track = SinkSourceTrack(
                        sourceId: trackId,
                        title: title,
                        artist: artists.isEmpty ? "Неизвестный артист" : artists,
                        durationMs: trackObj["durationMs"] as? Int,
                        artworkUrl: cover,
                        sourceUrl: sourceURL
                    )
                    return (title, [track])
                }
            }
        }

        // Attempt 2: HTML og:title fallback
        if let pageURL = URL(string: sourceURL) {
            var req = URLRequest(url: pageURL)
            req.timeoutInterval = 12
            req.setValue(browserUA, forHTTPHeaderField: "User-Agent")
            req.setValue("ru-RU,ru;q=0.9", forHTTPHeaderField: "Accept-Language")
            req.setValue("text/html", forHTTPHeaderField: "Accept")

            if let (data, response) = try? await URLSession.shared.data(for: req),
               let http = response as? HTTPURLResponse,
               (200..<300).contains(http.statusCode),
               let html = String(data: data, encoding: .utf8),
               let og = firstCapture(pattern: #"property="og:title"\s+content="([^"]+)""#, in: html) {
                let decoded = decodeHTMLEntities(og)
                if !decoded.isEmpty && !decoded.lowercased().contains("яндекс музыка") {
                    let parts = decoded.components(separatedBy: " — ")
                    let title = parts.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? decoded
                    let artist = parts.count >= 2
                        ? parts.dropFirst().joined(separator: " — ").trimmingCharacters(in: .whitespacesAndNewlines)
                        : "Неизвестный артист"
                    let track = SinkSourceTrack(
                        sourceId: trackId,
                        title: title,
                        artist: artist,
                        durationMs: nil,
                        artworkUrl: nil,
                        sourceUrl: sourceURL
                    )
                    return (title, [track])
                }
            }
        }

        throw SinkServerError(
            message: "Не удалось получить данные трека Яндекс Музыки. Попробуй Spotify или плейлист YouTube."
        )
    }

    // MARK: - YouTube

    /// Inspects a YouTube video via `youtubei/v1/player` using the embedded player client context
    /// so we get both real duration (`lengthSeconds`) and whether embedding is allowed
    /// (`playabilityStatus.playableInEmbed` / `status`).
    static func inspectYouTubeVideo(videoId: String) async -> YouTubeVideoInspection? {
        let embedBody: [String: Any] = ["context": ytEmbedContext, "videoId": videoId]
        let webBody: [String: Any] = ["context": ytContext, "videoId": videoId]

        let json: [String: Any]
        if let embedJson = try? await youtubeiPOST(endpoint: "player", body: embedBody) {
            json = embedJson
        } else if let webJson = try? await youtubeiPOST(endpoint: "player", body: webBody) {
            json = webJson
        } else {
            return nil
        }

        let details = json["videoDetails"] as? [String: Any]
        let playability = json["playabilityStatus"] as? [String: Any]
        let status = (playability?["status"] as? String)?.uppercased()
        let reason = (playability?["reason"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let explicitPlayableInEmbed = playability?["playableInEmbed"] as? Bool

        let lowerReason = (reason ?? "").lowercased()
        let isAgeRestricted =
            status == "LOGIN_REQUIRED" ||
            status == "AGE_CHECK_REQUIRED" ||
            status == "CONTENT_CHECK_REQUIRED" ||
            lowerReason.contains("age") ||
            lowerReason.contains("sign in") ||
            lowerReason.contains("confirm your age") ||
            lowerReason.contains("18") ||
            lowerReason.contains("возраст") ||
            lowerReason.contains("войдите")

        let statusAllowsPlay = (status == nil || status == "OK")
        let playableInEmbed: Bool
        if let explicit = explicitPlayableInEmbed {
            playableInEmbed = explicit && statusAllowsPlay
        } else {
            playableInEmbed = statusAllowsPlay
        }

        let rawTitle = (details?["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawAuthor = (details?["author"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let lengthSec = Int((details?["lengthSeconds"] as? String) ?? "") ?? 0

        return YouTubeVideoInspection(
            videoId: videoId,
            title: (rawTitle?.isEmpty == false) ? rawTitle : nil,
            author: (rawAuthor?.isEmpty == false) ? rawAuthor : nil,
            durationMs: lengthSec > 0 ? lengthSec * 1000 : nil,
            playableInEmbed: playableInEmbed,
            playabilityStatus: status,
            isAgeRestricted: isAgeRestricted,
            reason: (reason?.isEmpty == false) ? reason : nil
        )
    }

    private static func fetchYouTubeVideo(videoId: String) async throws -> (title: String, tracks: [SinkSourceTrack]) {
        let watchURL = "https://www.youtube.com/watch?v=\(videoId)"

        // Attempt 1: youtubei player (gives real lengthSeconds AND embed playability info)
        let inspected = await inspectYouTubeVideo(videoId: videoId)

        var title = inspected?.title ?? ""
        var author = inspected?.author ?? ""
        let durationMs = inspected?.durationMs

        // Attempt 2: oEmbed fallback/enrichment when title or author is missing
        if title.isEmpty || author.isEmpty,
           let encoded = watchURL.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
           let oembedURL = URL(string: "https://www.youtube.com/oembed?url=\(encoded)&format=json") {
            var req = URLRequest(url: oembedURL)
            req.timeoutInterval = 10
            req.setValue(browserUA, forHTTPHeaderField: "User-Agent")
            req.setValue("application/json", forHTTPHeaderField: "Accept")

            if let (data, response) = try? await URLSession.shared.data(for: req),
               let http = response as? HTTPURLResponse,
               (200..<300).contains(http.statusCode),
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if title.isEmpty {
                    title = ((json["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if author.isEmpty {
                    author = ((json["author_name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                }
            }
        }

        if title.isEmpty && inspected == nil {
            throw SinkServerError(message: "Не удалось загрузить информацию о видео YouTube")
        }

        let resolvedTitle = title.isEmpty ? "Видео YouTube" : title
        let resolvedAuthor = author.isEmpty ? "YouTube" : author
        let track = SinkSourceTrack(
            sourceId: videoId,
            title: resolvedTitle,
            artist: resolvedAuthor,
            durationMs: durationMs,
            artworkUrl: youtubeThumb(videoId),
            sourceUrl: watchURL
        )
        return (resolvedTitle, [track])
    }

    private static func fetchYouTubePlaylist(playlistId: String) async throws -> (title: String, tracks: [SinkSourceTrack]) {
        let json = try await youtubeiPOST(
            endpoint: "browse",
            body: ["context": ytContext, "browseId": "VL\(playlistId)"]
        )

        let title: String = {
            if let meta = json["metadata"] as? [String: Any],
               let pmr = meta["playlistMetadataRenderer"] as? [String: Any],
               let t = pmr["title"] as? String, !t.isEmpty {
                return t
            }
            if let header = json["header"] as? [String: Any],
               let phr = header["playlistHeaderRenderer"] as? [String: Any],
               let tObj = phr["title"] as? [String: Any],
               let t = tObj["simpleText"] as? String, !t.isEmpty {
                return t
            }
            return "Плейлист YouTube"
        }()

        var tracks: [SinkSourceTrack] = []
        var seen: Set<String> = []
        collectLockupTracks(node: json, tracks: &tracks, seen: &seen)

        if tracks.isEmpty {
            walkObjects(node: json) { obj in
                guard let videoId = obj["videoId"] as? String, videoId.count == 11, !seen.contains(videoId) else { return }
                let t = extractYouTubeText(obj["title"])
                guard let t, !t.isEmpty else { return }
                let artist = extractYouTubeText(obj["shortBylineText"])
                    ?? extractYouTubeText(obj["longBylineText"])
                    ?? "YouTube"
                let lengthText = extractYouTubeText(obj["lengthText"])
                seen.insert(videoId)
                tracks.append(SinkSourceTrack(
                    sourceId: videoId,
                    title: t,
                    artist: artist,
                    durationMs: parseLengthMs(lengthText),
                    artworkUrl: "https://i.ytimg.com/vi/\(videoId)/hqdefault.jpg",
                    sourceUrl: "https://www.youtube.com/watch?v=\(videoId)"
                ))
            }
        }

        guard !tracks.isEmpty else {
            throw SinkServerError(message: "В плейлисте YouTube нет доступных видео (или он закрыт).")
        }
        return (title, tracks)
    }

    static func searchYouTube(query: String, limit: Int = 8) async throws -> [SinkYouTubeSearchHit] {
        let json = try await youtubeiPOST(endpoint: "search", body: ["context": ytContext, "query": query])
        var hits: [SinkYouTubeSearchHit] = []
        var seen: Set<String> = []

        walkObjects(node: json) { obj in
            guard hits.count < limit else { return }
            guard let videoId = obj["videoId"] as? String, videoId.count == 11, !seen.contains(videoId) else { return }
            guard let title = extractYouTubeText(obj["title"]), !title.isEmpty else { return }
            let channel = extractYouTubeText(obj["ownerText"])
                ?? extractYouTubeText(obj["shortBylineText"])
                ?? extractYouTubeText(obj["longBylineText"])
                ?? ""
            let lengthText = extractYouTubeText(obj["lengthText"])
            seen.insert(videoId)
            hits.append(SinkYouTubeSearchHit(
                videoId: videoId,
                title: title,
                channel: channel,
                lengthText: lengthText
            ))
        }
        return hits
    }

    private static func youtubeiPOST(endpoint: String, body: [String: Any]) async throws -> [String: Any] {
        guard let url = URL(string: "https://www.youtube.com/youtubei/v1/\(endpoint)?prettyPrint=false") else {
            throw SinkServerError(message: "Некорректный адрес YouTube")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 15
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(browserUA, forHTTPHeaderField: "User-Agent")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status),
              let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else {
            throw SinkServerError(message: "YouTube временно недоступен (\(status)).")
        }
        return parsed
    }

    private static func collectLockupTracks(node: Any, tracks: inout [SinkSourceTrack], seen: inout Set<String>) {
        if let arr = node as? [Any] {
            for item in arr { collectLockupTracks(node: item, tracks: &tracks, seen: &seen) }
            return
        }
        guard let dict = node as? [String: Any] else { return }
        if let vm = dict["lockupViewModel"] as? [String: Any] {
            let contentId = (vm["contentId"] as? String) ?? (vm["uniqueId"] as? String)
            let meta = (vm["metadata"] as? [String: Any])?["lockupMetadataViewModel"] as? [String: Any]
            let title = (meta?["title"] as? [String: Any])?["content"] as? String
            var artist: String?
            if let cmeta = (meta?["metadata"] as? [String: Any])?["contentMetadataViewModel"] as? [String: Any],
               let rows = cmeta["metadataRows"] as? [[String: Any]] {
                for row in rows {
                    for part in (row["metadataParts"] as? [[String: Any]]) ?? [] {
                        if let text = (part["text"] as? [String: Any])?["content"] as? String, !text.isEmpty, artist == nil {
                            artist = text
                        }
                    }
                }
            }
            if let cid = contentId, cid.count == 11, let title, !title.isEmpty, !seen.contains(cid) {
                seen.insert(cid)
                tracks.append(SinkSourceTrack(
                    sourceId: cid,
                    title: title,
                    artist: artist ?? "YouTube",
                    durationMs: nil,
                    artworkUrl: "https://i.ytimg.com/vi/\(cid)/hqdefault.jpg",
                    sourceUrl: "https://www.youtube.com/watch?v=\(cid)"
                ))
            }
        }
        for value in dict.values {
            collectLockupTracks(node: value, tracks: &tracks, seen: &seen)
        }
    }

    private static func walkObjects(node: Any, visit: ([String: Any]) -> Void) {
        if let arr = node as? [Any] {
            for item in arr { walkObjects(node: item, visit: visit) }
            return
        }
        guard let dict = node as? [String: Any] else { return }
        if dict["videoId"] != nil && (dict["title"] != nil || dict["lengthText"] != nil || dict["ownerText"] != nil) {
            visit(dict)
        }
        for value in dict.values {
            walkObjects(node: value, visit: visit)
        }
    }

    private static func extractYouTubeText(_ node: Any?) -> String? {
        guard let dict = node as? [String: Any] else { return nil }
        if let simple = dict["simpleText"] as? String, !simple.isEmpty { return simple }
        if let runs = dict["runs"] as? [[String: Any]], let first = runs.first?["text"] as? String, !first.isEmpty {
            return first
        }
        return nil
    }

    private static func parseLengthMs(_ text: String?) -> Int? {
        guard let text else { return nil }
        let parts = text.split(separator: ":").compactMap { Int($0) }
        if parts.count == 3 { return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000 }
        if parts.count == 2 { return (parts[0] * 60 + parts[1]) * 1000 }
        return nil
    }

    // MARK: - YouTube Track Matching (port of server/match.ts, no match %)

    /// Searches YouTube for an embeddable alternative video matching `title`/`artist`
    /// while excluding already-failed video IDs (e.g. Content-ID or uploader embed-blocked clips).
    static func findEmbeddableAlternative(
        title: String,
        artist: String,
        excludeVideoIds: Set<String>,
        durationMs: Int? = nil
    ) async -> YouTubeEmbedAlternative? {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanArtist = artist.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanTitle.isEmpty else { return nil }

        // If the title already looks like "Artist - Track" (common on YouTube reupload channels
        // such as "Баста-Кинолента & Легенда" uploaded by a third-party channel "NARKOZ"),
        // searching the title alone first avoids locking onto the non-embeddable reupload channel.
        let titleHasArtistSeparator = cleanTitle.range(of: #"[-–—]"#, options: .regularExpression) != nil
        var queries: [String] = []
        if titleHasArtistSeparator || isPlaceholderArtist(cleanArtist) {
            queries.append(cleanTitle)
            queries.append("\(cleanTitle) audio")
            if !isPlaceholderArtist(cleanArtist) {
                queries.append("\(cleanArtist) \(cleanTitle)")
            }
        } else {
            queries.append("\(cleanArtist) - \(cleanTitle) audio")
            queries.append("\(cleanArtist) - \(cleanTitle)")
            queries.append("\(cleanArtist) \(cleanTitle) topic")
        }

        var collected: [SinkYouTubeSearchHit] = []
        var seenIds = excludeVideoIds
        for query in queries {
            let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            if let hits = try? await searchYouTube(query: trimmed, limit: 10) {
                for hit in hits where !seenIds.contains(hit.videoId) {
                    seenIds.insert(hit.videoId)
                    collected.append(hit)
                }
            }
            if collected.count >= 12 { break }
        }

        guard !collected.isEmpty else { return nil }

        // When scoring a YouTube track whose title already embeds "Artist - Song", split out
        // artist & song so we strictly match BOTH instead of falling back to an unrelated video.
        let (probeArtist, probeTitle) = splitEmbeddedArtistAndTitle(title: cleanTitle, artist: cleanArtist)
        let probeTrack = SinkSourceTrack(
            sourceId: "probe",
            title: probeTitle,
            artist: probeArtist,
            durationMs: durationMs,
            artworkUrl: nil,
            sourceUrl: nil
        )
        let ranked = collected
            .map { (hit: $0, score: scoreHit(track: probeTrack, hit: $0)) }
            .sorted { $0.score > $1.score }

        // Never fall back to unrelated wrong tracks when no candidate clears the confidence gate.
        let shortlist = Array(ranked.filter { $0.score >= 0.45 }.prefix(6))
        guard !shortlist.isEmpty else { return nil }

        for candidate in shortlist {
            let hit = candidate.hit
            if let inspected = await inspectYouTubeVideo(videoId: hit.videoId), inspected.playableInEmbed {
                let durFromInspect = inspected.durationMs.map { Int(round(Double($0) / 1000.0)) } ?? 0
                let durFromHit = parseLengthMs(hit.lengthText).map { Int(round(Double($0) / 1000.0)) } ?? 0
                let resolvedDuration = durFromInspect > 0 ? durFromInspect : durFromHit
                return YouTubeEmbedAlternative(
                    youtubeVideoId: hit.videoId,
                    youtubeTitle: inspected.title ?? hit.title,
                    durationSec: resolvedDuration,
                    artworkUrl: youtubeThumb(hit.videoId)
                )
            }
        }
        return nil
    }

    static func matchTrackToYouTube(track: SinkSourceTrack, platform: SinkSourcePlatform) async -> SinkMatchedTrack {
        if platform == .youtube {
            let inspected = await inspectYouTubeVideo(videoId: track.sourceId)
            let resolvedDurationMs = track.durationMs ?? inspected?.durationMs
            let baseDurationSec = resolvedDurationMs.map { Int(round(Double($0) / 1000.0)) } ?? 0

            // If the exact YouTube video disables embedding (Content ID / uploader setting),
            // proactively swap to an embeddable YouTube upload of the same track so in-app playback works.
            if let inspected, !inspected.playableInEmbed {
                if let alt = await findEmbeddableAlternative(
                    title: track.title,
                    artist: track.artist,
                    excludeVideoIds: [track.sourceId],
                    durationMs: resolvedDurationMs
                ) {
                    return SinkMatchedTrack(
                        id: "yt-\(track.sourceId)",
                        title: track.title,
                        artist: track.artist,
                        durationSec: alt.durationSec > 0 ? alt.durationSec : baseDurationSec,
                        artworkUrl: track.artworkUrl ?? alt.artworkUrl,
                        sourceUrl: track.sourceUrl,
                        platform: platform,
                        externalId: track.sourceId,
                        youtubeVideoId: alt.youtubeVideoId,
                        youtubeTitle: alt.youtubeTitle,
                        matchStatus: "matched",
                        matchNote: "Встраиваемая версия на YouTube"
                    )
                }
            }

            return SinkMatchedTrack(
                id: "yt-\(track.sourceId)",
                title: track.title,
                artist: track.artist,
                durationSec: baseDurationSec,
                artworkUrl: track.artworkUrl ?? youtubeThumb(track.sourceId),
                sourceUrl: track.sourceUrl,
                platform: platform,
                externalId: track.sourceId,
                youtubeVideoId: track.sourceId,
                youtubeTitle: track.title,
                matchStatus: "matched",
                matchNote: "Видео YouTube"
            )
        }

        let cleanArtist = isPlaceholderArtist(track.artist) ? "" : track.artist.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanTitle = track.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let primaryQuery = cleanArtist.isEmpty ? cleanTitle : "\(cleanArtist) - \(cleanTitle)"

        var hits: [SinkYouTubeSearchHit]
        do {
            hits = try await searchYouTube(query: primaryQuery, limit: 10)
        } catch {
            return unmatched(track: track, platform: platform, note: "Поиск YouTube временно недоступен")
        }

        var ranked = hits
            .map { (hit: $0, score: scoreHit(track: track, hit: $0)) }
            .sorted { $0.score > $1.score }

        // If the primary query didn't yield a confident match (e.g. cluttered results for a
        // common song name like "Атлантида"), try a targeted "Artist Title audio" search.
        if (ranked.first?.score ?? 0) < 0.50 {
            let secondaryQuery = cleanArtist.isEmpty ? "\(cleanTitle) audio" : "\(cleanArtist) \(cleanTitle) audio"
            if let extraHits = try? await searchYouTube(query: secondaryQuery, limit: 8), !extraHits.isEmpty {
                var seen = Set(hits.map(\.videoId))
                for h in extraHits where !seen.contains(h.videoId) {
                    seen.insert(h.videoId)
                    hits.append(h)
                }
                ranked = hits
                    .map { (hit: $0, score: scoreHit(track: track, hit: $0)) }
                    .sorted { $0.score > $1.score }
            }
        }

        guard !hits.isEmpty else {
            return unmatched(track: track, platform: platform, note: "На YouTube ничего не нашлось")
        }

        let minAcceptableScore = 0.48
        guard let top = ranked.first, top.score >= minAcceptableScore else {
            return unmatched(track: track, platform: platform, note: "Точное совпадение на YouTube не найдено")
        }

        // Prefer the highest-ranked candidate that actually permits embedded playback.
        var chosen = top.hit
        var inspectedDurationMs: Int?
        for candidate in ranked.prefix(5) where candidate.score >= minAcceptableScore {
            if let inspected = await inspectYouTubeVideo(videoId: candidate.hit.videoId) {
                if inspected.playableInEmbed {
                    chosen = candidate.hit
                    inspectedDurationMs = inspected.durationMs
                    break
                }
            } else {
                chosen = candidate.hit
                break
            }
        }

        let resolvedDurationMs = track.durationMs ?? inspectedDurationMs ?? parseLengthMs(chosen.lengthText)
        return SinkMatchedTrack(
            id: "\(platform.rawValue)-\(track.sourceId)-\(chosen.videoId)",
            title: track.title,
            artist: track.artist,
            durationSec: resolvedDurationMs.map { Int(round(Double($0) / 1000.0)) } ?? 0,
            artworkUrl: track.artworkUrl ?? youtubeThumb(chosen.videoId),
            sourceUrl: track.sourceUrl,
            platform: platform,
            externalId: track.sourceId,
            youtubeVideoId: chosen.videoId,
            youtubeTitle: chosen.title,
            matchStatus: "matched",
            matchNote: chosen.title.isEmpty ? "Найден на YouTube" : "«\(chosen.title)»"
        )
    }

    private static func isPlaceholderArtist(_ artist: String) -> Bool {
        let lower = artist.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return lower.isEmpty ||
            lower == "youtube" ||
            lower == "неизвестный артист" ||
            lower == "unknown artist" ||
            lower == "various artists"
    }

    private static func splitEmbeddedArtistAndTitle(title: String, artist: String) -> (artist: String, title: String) {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanArtist = artist.trimmingCharacters(in: .whitespacesAndNewlines)
        if !isPlaceholderArtist(cleanArtist) && cleanTitle.range(of: #"[-–—]"#, options: .regularExpression) == nil {
            return (cleanArtist, cleanTitle)
        }
        let separators = [" — ", " – ", " - ", "—", "–"]
        for sep in separators {
            if let range = cleanTitle.range(of: sep) {
                let left = String(cleanTitle[..<range.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
                let right = String(cleanTitle[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
                if !left.isEmpty && !right.isEmpty {
                    return (left, right)
                }
            }
        }
        return (isPlaceholderArtist(cleanArtist) ? "" : cleanArtist, cleanTitle)
    }

    private static func normalizeForMatch(_ s: String, stripBrackets: Bool = true) -> String {
        var out = s.lowercased().decomposedStringWithCompatibilityMapping
        out = out.replacingOccurrences(of: #"[\u0300-\u036f]"#, with: "", options: .regularExpression)
        out = out.replacingOccurrences(of: "ё", with: "е")
        if stripBrackets {
            let withoutBrackets = out.replacingOccurrences(of: #"\(.*?\)|\[.*?\]"#, with: " ", options: .regularExpression)
            if !withoutBrackets.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                out = withoutBrackets
            }
        }
        out = out.replacingOccurrences(
            of: #"\b(official|audio|video|lyrics?|topic|hd|hq|4k|mv|clip|remaster(?:ed)?|feat\.?|ft\.?|prod\.?|клип|премьера|аудио|текст|слова)\b"#,
            with: " ",
            options: [.regularExpression, .caseInsensitive]
        )
        out = out.replacingOccurrences(of: #"[^a-z0-9а-яіїґ\s]"#, with: " ", options: [.regularExpression, .caseInsensitive])
        out = out.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        return out.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func tokenize(_ s: String) -> Set<String> {
        let words = normalizeForMatch(s).split(separator: " ").map(String.init)
        let filtered = words.filter { $0.count > 1 }
        return Set(filtered.isEmpty ? words : filtered)
    }

    /// Lightweight Cyrillic -> Latin transliteration so e.g. "Максим Свобода" also matches
    /// "Maksim Svoboda" / "Maxim Svoboda" and "Кино" matches "Kino".
    private static func transliterateCyrillic(_ s: String) -> String {
        let map: [Character: String] = [
            "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e",
            "ж": "zh", "з": "z", "и": "i", "й": "i", "к": "k", "л": "l", "м": "m",
            "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
            "ф": "f", "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch",
            "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
            "і": "i", "ї": "i", "ґ": "g",
        ]
        var out = ""
        out.reserveCapacity(s.count)
        for ch in s {
            if let rep = map[ch] {
                out.append(rep)
            } else {
                out.append(ch)
            }
        }
        return out
    }

    private static func containsWholePhrase(_ haystack: String, phrase: String) -> Bool {
        guard !haystack.isEmpty, !phrase.isEmpty else { return false }
        let paddedHay = " \(haystack) "
        let paddedPhrase = " \(phrase) "
        return paddedHay.contains(paddedPhrase)
    }

    private static func scoreHit(track: SinkSourceTrack, hit: SinkYouTubeSearchHit) -> Double {
        let titleN = normalizeForMatch(track.title)
        let hitTitleN = normalizeForMatch(hit.title)
        let artistKnown = !isPlaceholderArtist(track.artist)
        let artistN = artistKnown ? normalizeForMatch(track.artist) : ""
        let channelN = normalizeForMatch(hit.channel)

        let trackTitleTokens = tokenize(track.title)
        let hitTitleTokens = tokenize(hit.title)
        let artistTokens = artistKnown ? tokenize(track.artist) : Set<String>()
        let hitCorpusTokens = tokenize("\(hit.title) \(hit.channel)")

        // 1. Title Match (compute precision AFTER removing artist tokens from hit title so
        //    canonical "Максим Свобода — Атлантида" scores 1.0 instead of getting penalized!).
        let titleOverlap = trackTitleTokens.intersection(hitTitleTokens).count
        let translitTrackTitleTokens = Set(trackTitleTokens.map(transliterateCyrillic))
        let translitHitTitleTokens = Set(hitTitleTokens.map(transliterateCyrillic))
        let translitTitleOverlap = translitTrackTitleTokens.intersection(translitHitTitleTokens).count
        let effectiveTitleOverlap = max(titleOverlap, translitTitleOverlap)
        let titleRecall = trackTitleTokens.isEmpty ? 0.0 : Double(effectiveTitleOverlap) / Double(trackTitleTokens.count)

        let titleTranslit = transliterateCyrillic(titleN)
        let hitTitleTranslit = transliterateCyrillic(hitTitleN)
        let exactTitlePhrase = containsWholePhrase(hitTitleN, phrase: titleN)
            || (!titleTranslit.isEmpty && containsWholePhrase(hitTitleTranslit, phrase: titleTranslit))

        let translitArtistTokens = Set(artistTokens.map(transliterateCyrillic))
        let hitTitleNonArtist = hitTitleTokens.subtracting(artistTokens)
        let denomTokens = hitTitleNonArtist.isEmpty ? hitTitleTokens : hitTitleNonArtist
        let translitDenomTokens = Set(denomTokens.map(transliterateCyrillic)).subtracting(translitArtistTokens)
        let effectiveDenomCount = max(1, min(denomTokens.count, translitDenomTokens.isEmpty ? denomTokens.count : translitDenomTokens.count))
        let denomOverlap = max(
            trackTitleTokens.intersection(denomTokens).count,
            translitTrackTitleTokens.intersection(translitDenomTokens.isEmpty ? translitHitTitleTokens : translitDenomTokens).count
        )
        let titlePrecision = denomTokens.isEmpty ? 0.0 : min(1.0, Double(denomOverlap) / Double(effectiveDenomCount))
        let titleF1 = (titleRecall + titlePrecision) > 0
            ? (2.0 * titleRecall * titlePrecision) / (titleRecall + titlePrecision)
            : 0.0

        // HARD GATE 1: Never match a different song by the same artist (e.g. zero title overlap).
        if !trackTitleTokens.isEmpty && !exactTitlePhrase {
            let minRecall = trackTitleTokens.count <= 2 ? 0.99 : 0.60
            if titleRecall < minRecall {
                return 0.0
            }
        }

        // 2. Artist Match (against BOTH hit title and channel, with transliteration fallback).
        var artistScore = 0.0
        if artistKnown && !artistN.isEmpty {
            let artistParts = artistN.components(separatedBy: CharacterSet(charactersIn: ",&/"))
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
            for part in artistParts {
                let partTranslit = transliterateCyrillic(part)
                if containsWholePhrase(hitTitleN, phrase: part) ||
                    containsWholePhrase(channelN, phrase: part) ||
                    (!partTranslit.isEmpty && (
                        containsWholePhrase(hitTitleTranslit, phrase: partTranslit) ||
                        containsWholePhrase(transliterateCyrillic(channelN), phrase: partTranslit)
                    )) {
                    artistScore = max(artistScore, 1.0)
                }
            }
            if artistScore < 1.0 && !artistTokens.isEmpty {
                let directOverlap = artistTokens.intersection(hitCorpusTokens).count
                let directRecall = Double(directOverlap) / Double(artistTokens.count)
                let translitCorpusTokens = Set(hitCorpusTokens.map(transliterateCyrillic))
                let translitRecall = Double(translitArtistTokens.intersection(translitCorpusTokens).count)
                    / Double(translitArtistTokens.count)
                artistScore = max(artistScore, max(directRecall, translitRecall))
            }

            // HARD GATE 2: Never match a same-named song by a completely different artist
            // (e.g. "Филипп Киркоров — Атлантида" when looking for "Максим Свобода — Атлантида").
            let minArtistRecall = artistTokens.count <= 2 ? 0.50 : 0.45
            if artistScore < minArtistRecall {
                return 0.0
            }
        }

        // 3. Duration consistency (rejects full albums, 1-hour loops, Shorts, and wrong songs).
        var durationBonus = 0.0
        if let trackMs = track.durationMs, trackMs > 0,
           let hitMs = parseLengthMs(hit.lengthText), hitMs > 0 {
            let trackSec = Double(trackMs) / 1000.0
            let hitSec = Double(hitMs) / 1000.0
            let diff = abs(trackSec - hitSec)
            if diff <= 10 {
                durationBonus += 0.12
            } else if diff <= 25 {
                durationBonus += 0.06
            } else if hitSec < 45 && trackSec >= 90 {
                durationBonus -= 0.35
            } else if diff > 180 {
                durationBonus -= 0.40
            } else if diff > 90 {
                durationBonus -= 0.20
            }
        }

        // 4. Version quality signals (prefer Topic / Official Audio; penalize covers/remixes/karaoke).
        var bonus = 0.0
        if hit.channel.range(of: #"\btopic\b"#, options: [.regularExpression, .caseInsensitive]) != nil {
            bonus += 0.10
        }
        if hit.title.range(of: #"official\s+audio"#, options: [.regularExpression, .caseInsensitive]) != nil {
            bonus += 0.07
        } else if hit.title.range(of: "official", options: .caseInsensitive) != nil ||
            hit.channel.range(of: "official", options: .caseInsensitive) != nil {
            bonus += 0.04
        }

        let junkPattern = #"karaoke|караоке|cover|кавер|минус(?:овка)?|nightcore|sped\s*up|slowed|8d|reverb|mashup|мешап|реакция|reaction|разбор|tutorial|lesson|full\s*album|весь\s*альбом|1\s*hour|10\s*hours|snippet|сниппет|тизер|teaser"#
        if hit.title.range(of: junkPattern, options: [.regularExpression, .caseInsensitive]) != nil &&
            track.title.range(of: junkPattern, options: [.regularExpression, .caseInsensitive]) == nil {
            bonus -= 0.45
        }

        let altVersionPattern = #"\b(remix|ремикс|live|лайв|концерт|concert|acoustic|акустика|instrumental|инструментал)\b"#
        if hit.title.range(of: altVersionPattern, options: [.regularExpression, .caseInsensitive]) != nil &&
            track.title.range(of: altVersionPattern, options: [.regularExpression, .caseInsensitive]) == nil {
            bonus -= 0.25
        }

        let titleComponent = (titleF1 * 0.42) + (exactTitlePhrase ? 0.14 : 0.0)
        let artistComponent = artistKnown ? (artistScore * 0.34) : 0.22
        let raw = titleComponent + artistComponent + durationBonus + bonus
        return max(0.0, min(0.99, raw))
    }

    private static func youtubeThumb(_ videoId: String) -> String {
        "https://i.ytimg.com/vi/\(videoId)/hqdefault.jpg"
    }

    private static func unmatched(track: SinkSourceTrack, platform: SinkSourcePlatform, note: String) -> SinkMatchedTrack {
        SinkMatchedTrack(
            id: "\(platform.rawValue)-\(track.sourceId)-unmatched",
            title: track.title,
            artist: track.artist,
            durationSec: track.durationMs.map { Int(round(Double($0) / 1000.0)) } ?? 0,
            artworkUrl: track.artworkUrl,
            sourceUrl: track.sourceUrl,
            platform: platform,
            externalId: track.sourceId,
            youtubeVideoId: nil,
            youtubeTitle: nil,
            matchStatus: "unmatched",
            matchNote: note
        )
    }

    // MARK: - Helpers

    private static func firstCapture(pattern: String, in text: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        guard let match = regex.firstMatch(in: text, range: range),
              match.numberOfRanges > 1,
              let r = Range(match.range(at: 1), in: text)
        else { return nil }
        return String(text[r])
    }

    private static func decodeHTMLEntities(_ s: String) -> String {
        s.replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
    }
}
