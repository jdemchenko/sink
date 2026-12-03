import Foundation

// Mirror of Sink web app models (`src/lib/types.ts`) for native extension UI & REST import.
struct SinkTrack: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let artist: String
    let durationSec: Double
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

    var formattedDuration: String {
        let total = max(0, Int(durationSec))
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

    enum CodingKeys: String, CodingKey {
        case currentTrackId
        case queue
        case orderedQueue
        case isPlaying
        case positionSec
        case shuffle
        case repeatEnabled = "repeat"
        case videoOpen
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
