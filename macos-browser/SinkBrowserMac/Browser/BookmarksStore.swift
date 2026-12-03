import Combine
import Foundation

@MainActor
final class BookmarksStore: ObservableObject {
    @Published private(set) var bookmarks: [BookmarkItem] = []

    private let fileURL: URL

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let appDir = dir.appendingPathComponent("SinkBrowserMac", isDirectory: true)
        try? FileManager.default.createDirectory(at: appDir, withIntermediateDirectories: true)
        self.fileURL = appDir.appendingPathComponent("bookmarks.json")
        load()
    }

    var quickDialItems: [BookmarkItem] {
        bookmarks.filter(\.isQuickDial)
    }

    func isBookmarked(url: URL?) -> Bool {
        guard let target = normalized(url?.absoluteString) else { return false }
        return bookmarks.contains { normalized($0.urlString) == target }
    }

    func toggleBookmark(title: String, url: URL?, isQuickDial: Bool = false) {
        guard let url else { return }
        let target = normalized(url.absoluteString)
        if let idx = bookmarks.firstIndex(where: { normalized($0.urlString) == target }) {
            bookmarks.remove(at: idx)
        } else {
            let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? (url.host ?? url.absoluteString)
                : title
            bookmarks.insert(
                BookmarkItem(title: cleanTitle, urlString: url.absoluteString, isQuickDial: isQuickDial),
                at: 0
            )
        }
        save()
    }

    func addBookmark(title: String, urlString: String, isQuickDial: Bool = false) {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        bookmarks.insert(
            BookmarkItem(
                title: cleanTitle.isEmpty ? urlString : cleanTitle,
                urlString: urlString,
                folder: isQuickDial ? "Быстрый доступ" : "Закладки",
                isQuickDial: isQuickDial
            ),
            at: 0
        )
        save()
    }

    func remove(_ item: BookmarkItem) {
        bookmarks.removeAll { $0.id == item.id }
        save()
    }

    func toggleQuickDial(_ item: BookmarkItem) {
        guard let idx = bookmarks.firstIndex(where: { $0.id == item.id }) else { return }
        bookmarks[idx].isQuickDial.toggle()
        save()
    }

    private func normalized(_ raw: String?) -> String? {
        guard let raw else { return nil }
        return raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    private func load() {
        guard let data = try? Data(contentsOf: fileURL),
              let decoded = try? JSONDecoder().decode([BookmarkItem].self, from: data),
              !decoded.isEmpty else {
            bookmarks = BookmarkItem.defaultQuickDial
            save()
            return
        }
        bookmarks = decoded
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(bookmarks) else { return }
        try? data.write(to: fileURL, options: [.atomic])
    }
}

@MainActor
final class HistoryStore: ObservableObject {
    @Published private(set) var entries: [HistoryEntry] = []

    private let fileURL: URL
    private let maxEntries = 500

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let appDir = dir.appendingPathComponent("SinkBrowserMac", isDirectory: true)
        try? FileManager.default.createDirectory(at: appDir, withIntermediateDirectories: true)
        self.fileURL = appDir.appendingPathComponent("history.json")
        load()
    }

    func recordVisit(title: String, url: URL) {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return }
        let urlString = url.absoluteString
        entries.removeAll { $0.urlString == urlString }
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? (url.host ?? urlString)
            : title
        entries.insert(HistoryEntry(title: cleanTitle, urlString: urlString, visitedAt: Date()), at: 0)
        if entries.count > maxEntries {
            entries = Array(entries.prefix(maxEntries))
        }
        save()
    }

    func remove(_ entry: HistoryEntry) {
        entries.removeAll { $0.id == entry.id }
        save()
    }

    func clearAll() {
        entries.removeAll()
        save()
    }

    private func load() {
        guard let data = try? Data(contentsOf: fileURL),
              let decoded = try? JSONDecoder().decode([HistoryEntry].self, from: data) else {
            entries = []
            return
        }
        entries = decoded
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(entries) else { return }
        try? data.write(to: fileURL, options: [.atomic])
    }
}
