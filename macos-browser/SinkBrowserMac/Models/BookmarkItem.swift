import Foundation

struct BookmarkItem: Identifiable, Codable, Equatable, Hashable {
    let id: UUID
    var title: String
    var urlString: String
    var folder: String
    var isQuickDial: Bool
    var createdAt: Date

    init(
        id: UUID = UUID(),
        title: String,
        urlString: String,
        folder: String = "Закладки",
        isQuickDial: Bool = false,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.title = title
        self.urlString = urlString
        self.folder = folder
        self.isQuickDial = isQuickDial
        self.createdAt = createdAt
    }

    var url: URL? { URL(string: urlString) }
    var host: String { url?.host ?? urlString }

    static let defaultQuickDial: [BookmarkItem] = [
        BookmarkItem(title: "YouTube", urlString: "https://www.youtube.com", folder: "Быстрый доступ", isQuickDial: true),
        BookmarkItem(title: "Яндекс Музыка", urlString: "https://music.yandex.ru", folder: "Быстрый доступ", isQuickDial: true),
        BookmarkItem(title: "Spotify", urlString: "https://open.spotify.com", folder: "Быстрый доступ", isQuickDial: true),
        BookmarkItem(title: "Википедия", urlString: "https://ru.wikipedia.org", folder: "Быстрый доступ", isQuickDial: true),
        BookmarkItem(title: "Хабр", urlString: "https://habr.com", folder: "Быстрый доступ", isQuickDial: true),
        BookmarkItem(title: "GitHub", urlString: "https://github.com", folder: "Быстрый доступ", isQuickDial: true),
    ]
}

struct HistoryEntry: Identifiable, Codable, Equatable {
    let id: UUID
    var title: String
    var urlString: String
    var visitedAt: Date

    init(id: UUID = UUID(), title: String, urlString: String, visitedAt: Date = Date()) {
        self.id = id
        self.title = title
        self.urlString = urlString
        self.visitedAt = visitedAt
    }

    var url: URL? { URL(string: urlString) }
    var host: String { url?.host ?? urlString }
}

struct DownloadItem: Identifiable, Equatable {
    enum State: Equatable {
        case downloading(progress: Double, bytesWritten: Int64, expectedBytes: Int64)
        case completed(fileURL: URL)
        case failed(message: String)
        case cancelled
    }

    let id: UUID
    var filename: String
    var sourceURL: URL?
    var state: State
    var createdAt: Date

    init(
        id: UUID = UUID(),
        filename: String,
        sourceURL: URL?,
        state: State,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.filename = filename
        self.sourceURL = sourceURL
        self.state = state
        self.createdAt = createdAt
    }
}
