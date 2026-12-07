import Foundation

@MainActor
final class BookmarksStore: ObservableObject {
    @Published private(set) var bookmarks: [BookmarkItem] = []

    private let fileURL: URL

    var quickDialItems: [BookmarkItem] {
        bookmarks.filter { $0.isPinnedQuickDial }
    }

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
            .appendingPathComponent("SinkBrowser", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.fileURL = dir.appendingPathComponent("bookmarks.json")
        load()
    }

    func isBookmarked(url: URL?) -> Bool {
        guard let target = url?.absoluteString else { return false }
        return bookmarks.contains { $0.urlString.caseInsensitiveCompare(target) == .orderedSame }
    }

    func toggleBookmark(title: String, url: URL) {
        if let idx = bookmarks.firstIndex(where: { $0.urlString.caseInsensitiveCompare(url.absoluteString) == .orderedSame }) {
            bookmarks.remove(at: idx)
        } else {
            let item = BookmarkItem(
                title: title.isEmpty ? (url.host ?? url.absoluteString) : title,
                urlString: url.absoluteString,
                iconSystemName: "bookmark.fill",
                accentHex: "#14B8A6",
                isPinnedQuickDial: false
            )
            bookmarks.insert(item, at: 0)
        }
        save()
    }

    func addBookmark(title: String, urlString: String, pinToQuickDial: Bool = false) {
        let item = BookmarkItem(
            title: title,
            urlString: urlString,
            iconSystemName: pinToQuickDial ? "star.fill" : "bookmark.fill",
            isPinnedQuickDial: pinToQuickDial
        )
        bookmarks.insert(item, at: 0)
        save()
    }

    func remove(_ item: BookmarkItem) {
        bookmarks.removeAll { $0.id == item.id }
        save()
    }

    func togglePin(_ item: BookmarkItem) {
        guard let idx = bookmarks.firstIndex(where: { $0.id == item.id }) else { return }
        bookmarks[idx].isPinnedQuickDial.toggle()
        save()
    }

    private func load() {
        if let data = try? Data(contentsOf: fileURL),
           var decoded = try? JSONDecoder().decode([BookmarkItem].self, from: data),
           !decoded.isEmpty {
            var migrated = false
            for idx in decoded.indices {
                if BrowserSettings.isBlockedLegacyRemoteHost(decoded[idx].urlString) {
                    decoded[idx].urlString = SinkEmbeddedServer.shared.baseURL.absoluteString
                    migrated = true
                }
            }
            bookmarks = decoded
            if migrated { save() }
        } else {
            bookmarks = BookmarkItem.defaultQuickDial
            save()
        }
    }

    private static let ioQueue = DispatchQueue(label: "bot.grok.sink.bookmarks-io", qos: .utility)

    private func save() {
        let snapshot = bookmarks
        let destination = fileURL
        Self.ioQueue.async {
            if let data = try? JSONEncoder().encode(snapshot) {
                try? data.write(to: destination, options: .atomic)
            }
        }
    }
}

@MainActor
final class HistoryStore: ObservableObject {
    @Published private(set) var entries: [HistoryEntry] = []

    private let fileURL: URL
    private let maxEntries = 500

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
            .appendingPathComponent("SinkBrowser", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.fileURL = dir.appendingPathComponent("history.json")
        load()
    }

    func record(title: String, url: URL) {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let entry = HistoryEntry(
            title: cleanTitle.isEmpty ? (url.host ?? url.absoluteString) : cleanTitle,
            urlString: url.absoluteString
        )
        // Deduplicate immediate repeat visits
        entries.removeAll { $0.urlString == entry.urlString }
        entries.insert(entry, at: 0)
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

    func clearLastHour() {
        let cutoff = Date().addingTimeInterval(-3600)
        entries.removeAll { $0.visitedAt >= cutoff }
        save()
    }

    private func load() {
        guard let data = try? Data(contentsOf: fileURL),
              let decoded = try? JSONDecoder().decode([HistoryEntry].self, from: data) else { return }
        entries = decoded
    }

    private static let ioQueue = DispatchQueue(label: "bot.grok.sink.history-io", qos: .utility)

    private func save() {
        let snapshot = entries
        let destination = fileURL
        Self.ioQueue.async {
            if let data = try? JSONEncoder().encode(snapshot) {
                try? data.write(to: destination, options: .atomic)
            }
        }
    }
}
