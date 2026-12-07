import Foundation

// Mirror of Sink web app models (`src/lib/types.ts`) for native extension UI & REST import.
struct SinkTrack: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let artist: String
    var durationSec: Double
    let youtubeId: String?
    let youtubeTitle: String?
    let matchStatus: String?
    let matchNote: String?
    let artworkUrl: String?
    let sourceUrl: String?
    let platform: String?

    var isPlayable: Bool {
        guard let youtubeId, !youtubeId.isEmpty else { return false }
        return matchStatus != "unmatched"
    }

    var effectiveArtworkURL: URL? {
        if let raw = artworkUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
           !raw.isEmpty,
           let url = URL(string: raw) {
            return url
        }
        if let yt = youtubeId?.trimmingCharacters(in: .whitespacesAndNewlines),
           !yt.isEmpty {
            return URL(string: "https://i.ytimg.com/vi/\(yt)/hqdefault.jpg")
        }
        return nil
    }

    var formattedDuration: String {
        let total = Int(durationSec.rounded())
        guard total > 0 else { return "--:--" }
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}

struct SinkPlaylist: Identifiable, Codable, Hashable {
    let id: String
    let name: String
    let description: String?
    let trackIds: [String]
    let createdAt: String?
    let sourceUrl: String?
    let platform: String?
}

struct SinkLibraryState: Codable {
    var playlists: [SinkPlaylist] = []
    var tracks: [String: SinkTrack] = [:]

    func tracks(for playlist: SinkPlaylist) -> [SinkTrack] {
        playlist.trackIds.compactMap { tracks[$0] }
    }

    /// Deduplicated list of every track in the library (preserving playlist order, plus any ungrouped tracks).
    var allTracks: [SinkTrack] {
        var seen = Set<String>()
        var result: [SinkTrack] = []
        for playlist in playlists {
            for id in playlist.trackIds where !seen.contains(id) {
                if let track = tracks[id] {
                    seen.insert(id)
                    result.append(track)
                }
            }
        }
        let remaining = tracks.values
            .filter { !seen.contains($0.id) }
            .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        result.append(contentsOf: remaining)
        return result
    }

    func coverArtworkURL(for playlist: SinkPlaylist) -> URL? {
        tracks(for: playlist).compactMap(\.effectiveArtworkURL).first
    }

    /// Mirrors Sink web app's `findSharedArtworkUrls`: if 3+ tracks share an identical cover URL
    /// (typically a playlist-level fallback image), hide it on individual rows so covers stay distinct.
    func sharedArtworkURLs(for playlist: SinkPlaylist) -> Set<String> {
        sharedArtworkURLs(for: tracks(for: playlist))
    }

    func sharedArtworkURLs(for items: [SinkTrack]) -> Set<String> {
        guard items.count >= 3 else { return [] }
        var counts: [String: Int] = [:]
        for item in items {
            if let raw = item.artworkUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
                counts[raw, default: 0] += 1
            }
        }
        let threshold = max(3, Int(Double(items.count) * 0.6))
        return Set(counts.compactMap { $0.value >= threshold ? $0.key : nil })
    }
}

struct SinkPlayerState: Codable {
    var currentTrackId: String?
    var queue: [String] = []
    var orderedQueue: [String] = []
    var isPlaying: Bool = false
    var positionSec: Double = 0
    var shuffle: Bool = false
    var repeatEnabled: Bool = false
    var videoOpen: Bool = false
    var embedError: String? = nil

    enum CodingKeys: String, CodingKey {
        case currentTrackId
        case queue
        case orderedQueue
        case isPlaying
        case positionSec
        case shuffle
        case repeatEnabled = "repeat"
        case videoOpen
        case embedError
    }
}

struct SinkImportJobTrack: Codable, Identifiable {
    let id: String
    let title: String
    let artist: String
    let durationSec: Double
    let artworkUrl: String?
    let sourceUrl: String?
    let platform: String
    let youtubeVideoId: String?
    let youtubeTitle: String?
    let matchStatus: String
    let matchNote: String?
}

struct SinkImportJob: Codable, Identifiable {
    let id: String
    let status: String
    let platform: String
    let sourceUrl: String
    let playlistName: String
    let message: String
    let total: Int
    let processed: Int
    let matched: Int
    let unmatched: Int
    let playlistId: String?
    let error: String?
    let tracks: [SinkImportJobTrack]

    var progress: Double {
        guard total > 0 else { return status == "succeeded" ? 1.0 : 0.0 }
        return min(1.0, Double(processed) / Double(total))
    }
}

enum MusicPlatform: String {
    case spotify = "Spotify"
    case yandex = "Яндекс Музыка"
    case youtube = "YouTube"

    var badgeIcon: String {
        switch self {
        case .spotify: return "dot.radiowaves.left.and.right"
        case .yandex: return "music.note.list"
        case .youtube: return "play.rectangle.fill"
        }
    }
}

struct DetectedMusicLink: Equatable {
    let url: URL
    let platform: MusicPlatform
    let kindLabel: String
}
