import Foundation

struct BookmarkItem: Identifiable, Codable, Hashable {
    let id: UUID
    var title: String
    var urlString: String
    var iconSystemName: String
    var accentHex: String
    var isPinnedQuickDial: Bool
    var createdAt: Date

    var url: URL? { URL(string: urlString) }

    init(
        id: UUID = UUID(),
        title: String,
        urlString: String,
        iconSystemName: String = "globe",
        accentHex: String = "#14B8A6",
        isPinnedQuickDial: Bool = false,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.title = title
        self.urlString = urlString
        self.iconSystemName = iconSystemName
        self.accentHex = accentHex
        self.isPinnedQuickDial = isPinnedQuickDial
        self.createdAt = createdAt
    }

    static let defaultQuickDial: [BookmarkItem] = [
        BookmarkItem(
            title: "Синк",
            urlString: "https://sink.apps.grok.bot",
            iconSystemName: "waveform",
            accentHex: "#14B8A6",
            isPinnedQuickDial: true
        ),
        BookmarkItem(
            title: "YouTube",
            urlString: "https://m.youtube.com",
            iconSystemName: "play.rectangle.fill",
            accentHex: "#EF4444",
            isPinnedQuickDial: true
        ),
        BookmarkItem(
            title: "YouTube Music",
            urlString: "https://music.youtube.com",
            iconSystemName: "music.note.tv",
            accentHex: "#F43F5E",
            isPinnedQuickDial: true
        ),
        BookmarkItem(
            title: "Spotify",
            urlString: "https://open.spotify.com",
            iconSystemName: "dot.radiowaves.left.and.right",
            accentHex: "#22C55E",
            isPinnedQuickDial: true
        ),
        BookmarkItem(
            title: "Яндекс Музыка",
            urlString: "https://music.yandex.ru",
            iconSystemName: "music.note.list",
            accentHex: "#F59E0B",
            isPinnedQuickDial: true
        ),
        BookmarkItem(
            title: "Wikipedia",
            urlString: "https://ru.wikipedia.org",
            iconSystemName: "book.closed.fill",
            accentHex: "#64748B",
            isPinnedQuickDial: true
        ),
        BookmarkItem(
            title: "Habr",
            urlString: "https://habr.com/ru/",
            iconSystemName: "newspaper.fill",
            accentHex: "#0EA5E9",
            isPinnedQuickDial: true
        ),
        BookmarkItem(
            title: "GitHub",
            urlString: "https://github.com",
            iconSystemName: "chevron.left.forwardslash.chevron.right",
            accentHex: "#6366F1",
            isPinnedQuickDial: true
        ),
    ]
}

struct HistoryEntry: Identifiable, Codable, Hashable {
    let id: UUID
    var title: String
    var urlString: String
    var visitedAt: Date

    var url: URL? { URL(string: urlString) }

    init(id: UUID = UUID(), title: String, urlString: String, visitedAt: Date = Date()) {
        self.id = id
        self.title = title
        self.urlString = urlString
        self.visitedAt = visitedAt
    }
}

struct DownloadItem: Identifiable, Codable {
    enum State: String, Codable {
        case downloading
        case completed
        case failed
        case cancelled
    }

    let id: UUID
    var filename: String
    var sourceURLString: String
    var localPath: String?
    var totalBytes: Int64
    var receivedBytes: Int64
    var state: State
    var errorMessage: String?
    var createdAt: Date

    var progress: Double {
        guard totalBytes > 0 else { return state == .completed ? 1.0 : 0.0 }
        return min(1.0, max(0.0, Double(receivedBytes) / Double(totalBytes)))
    }

    var localURL: URL? {
        guard let localPath else { return nil }
        return URL(fileURLWithPath: localPath)
    }

    var formattedSize: String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        if totalBytes > 0 {
            return formatter.string(fromByteCount: totalBytes)
        }
        if receivedBytes > 0 {
            return formatter.string(fromByteCount: receivedBytes)
        }
        return "—"
    }
}
