import Foundation

/// Offline-first lyrics lookup service backed by local SQLite cache + LRCLIB public API.
enum SinkLyricsService {
    private static let maxLyricsLength = 20_000
    private static let userAgent = "SinkBrowser-macOS/1.0 (embedded-local)"

    struct LookupResult: Sendable {
        let lyrics: String?
        let source: String
    }

    static func normalizeLyrics(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let unified = raw.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var cleaned = ""
        cleaned.reserveCapacity(min(unified.count, maxLyricsLength))
        for scalar in unified.unicodeScalars {
            let v = scalar.value
            if v == 9 || v == 10 || (v >= 32 && v != 127) {
                cleaned.unicodeScalars.append(scalar)
            }
        }
        let trimmed = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.count > maxLyricsLength {
            return String(trimmed.prefix(maxLyricsLength)).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return trimmed
    }

    static func stripLRCTimestamps(_ synced: String) -> String {
        let lines = synced.components(separatedBy: .newlines)
        let stripped = lines.map { line in
            line.replacingOccurrences(
                of: #"^(\s*\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]\s*)+"#,
                with: "",
                options: .regularExpression
            )
        }
        return stripped.joined(separator: "\n")
    }

    static func lookup(
        trackId: String?,
        title: String,
        artist: String,
        durationSec: Int?,
        store: SinkSQLiteStore = .shared
    ) async -> LookupResult {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanArtist = artist.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanTitle.isEmpty else {
            return LookupResult(lyrics: nil, source: "none")
        }

        // 1. Offline SQLite cache hit first
        if let cached = await store.lookupLyrics(trackId: trackId, title: cleanTitle, artist: cleanArtist) {
            return LookupResult(lyrics: cached.lyrics, source: "cache")
        }

        // 2. Network lookup via LRCLIB (gracefully returns nil when offline)
        if let found = await fetchFromLRCLIB(title: cleanTitle, artist: cleanArtist, durationSec: durationSec),
           let normalized = normalizeLyrics(found) {
            await store.saveLyrics(
                trackId: trackId,
                title: cleanTitle,
                artist: cleanArtist,
                lyrics: normalized,
                source: "lrclib"
            )
            return LookupResult(lyrics: normalized, source: "lrclib")
        }

        return LookupResult(lyrics: nil, source: "none")
    }

    private struct LRCLIBRecord: Decodable {
        let plainLyrics: String?
        let syncedLyrics: String?
        let instrumental: Bool?
    }

    private static func fetchFromLRCLIB(title: String, artist: String, durationSec: Int?) async -> String? {
        // Attempt 1: exact /api/get
        var getComps = URLComponents(string: "https://lrclib.net/api/get")
        var items = [
            URLQueryItem(name: "track_name", value: title),
            URLQueryItem(name: "artist_name", value: artist),
        ]
        if let durationSec, durationSec > 0 {
            items.append(URLQueryItem(name: "duration", value: String(durationSec)))
        }
        getComps?.queryItems = items

        if let url = getComps?.url, let record: LRCLIBRecord = await fetchJSON(url: url),
           let text = extractText(from: record) {
            return text
        }

        // Attempt 2: fuzzy /api/search
        var searchComps = URLComponents(string: "https://lrclib.net/api/search")
        let query = artist.isEmpty ? title : "\(artist) \(title)"
        searchComps?.queryItems = [URLQueryItem(name: "q", value: query)]

        if let url = searchComps?.url, let records: [LRCLIBRecord] = await fetchJSON(url: url) {
            for record in records {
                if let text = extractText(from: record) {
                    return text
                }
            }
        }

        return nil
    }

    private static func extractText(from record: LRCLIBRecord) -> String? {
        if record.instrumental == true { return nil }
        if let plain = record.plainLyrics?.trimmingCharacters(in: .whitespacesAndNewlines), !plain.isEmpty {
            return plain
        }
        if let synced = record.syncedLyrics?.trimmingCharacters(in: .whitespacesAndNewlines), !synced.isEmpty {
            let stripped = stripLRCTimestamps(synced).trimmingCharacters(in: .whitespacesAndNewlines)
            return stripped.isEmpty ? nil : stripped
        }
        return nil
    }

    private static func fetchJSON<T: Decodable>(url: URL) async -> T? {
        var req = URLRequest(url: url)
        req.timeoutInterval = 8
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode)
        else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }
}
