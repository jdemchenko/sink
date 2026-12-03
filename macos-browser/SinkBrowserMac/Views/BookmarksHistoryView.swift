import SwiftUI

struct BookmarksHistoryView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var bookmarksStore: BookmarksStore
    @ObservedObject var historyStore: HistoryStore

    enum Tab: String, CaseIterable {
        case bookmarks = "Закладки"
        case history = "История"
    }

    @State private var selectedTab: Tab = .bookmarks
    @State private var searchText: String = ""

    init(coordinator: AppCoordinator) {
        self.coordinator = coordinator
        self.bookmarksStore = coordinator.bookmarksStore
        self.historyStore = coordinator.historyStore
    }

    private var filteredBookmarks: [BookmarkItem] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return bookmarksStore.bookmarks }
        return bookmarksStore.bookmarks.filter {
            $0.title.lowercased().contains(q) || $0.urlString.lowercased().contains(q)
        }
    }

    private var filteredHistory: [HistoryEntry] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return historyStore.entries }
        return historyStore.entries.filter {
            $0.title.lowercased().contains(q) || $0.urlString.lowercased().contains(q)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 8) {
                Picker("", selection: $selectedTab) {
                    ForEach(Tab.allCases, id: \.self) { tab in
                        Text(tab.rawValue).tag(tab)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()

                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                    TextField("Поиск…", text: $searchText)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12.5))
                    if !searchText.isEmpty {
                        Button { searchText = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.borderless)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 7))
            }
            .padding(12)

            Divider()

            if selectedTab == .bookmarks {
                bookmarksList
            } else {
                historyList
            }
        }
        .frame(width: 380, height: 440)
    }

    private var bookmarksList: some View {
        Group {
            if filteredBookmarks.isEmpty {
                ContentUnavailableView("Закладок пока нет", systemImage: "star")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 4) {
                        ForEach(filteredBookmarks) { item in
                            HStack(spacing: 10) {
                                Image(systemName: item.isQuickDial ? "star.fill" : "bookmark.fill")
                                    .font(.system(size: 12))
                                    .foregroundStyle(item.isQuickDial ? SinkTheme.warning : SinkTheme.teal)

                                VStack(alignment: .leading, spacing: 1) {
                                    Text(item.title)
                                        .font(.system(size: 12.5, weight: .medium))
                                        .lineLimit(1)
                                    Text(item.host)
                                        .font(.system(size: 11))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }

                                Spacer()

                                Button {
                                    bookmarksStore.toggleQuickDial(item)
                                } label: {
                                    Image(systemName: item.isQuickDial ? "pin.slash" : "pin")
                                        .font(.system(size: 11))
                                        .foregroundStyle(.secondary)
                                }
                                .buttonStyle(.borderless)
                                .help(item.isQuickDial ? "Убрать с быстрого доступа" : "Закрепить на стартовой")

                                Button {
                                    bookmarksStore.remove(item)
                                } label: {
                                    Image(systemName: "trash")
                                        .font(.system(size: 11))
                                        .foregroundStyle(.secondary)
                                }
                                .buttonStyle(.borderless)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(SinkTheme.surfaceCard.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                            .contentShape(Rectangle())
                            .onTapGesture {
                                if let url = item.url {
                                    coordinator.tabManager.navigateActiveTab(to: url)
                                    coordinator.isBookmarksPresented = false
                                }
                            }
                            .contextMenu {
                                if let url = item.url {
                                    Button("Открыть в новой вкладке") {
                                        coordinator.tabManager.createTab(url: url, select: true)
                                        coordinator.isBookmarksPresented = false
                                    }
                                }
                                Button("Удалить", role: .destructive) {
                                    bookmarksStore.remove(item)
                                }
                            }
                        }
                    }
                    .padding(10)
                }
            }
        }
    }

    private var historyList: some View {
        VStack(spacing: 0) {
            if filteredHistory.isEmpty {
                ContentUnavailableView("История пуста", systemImage: "clock")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 4) {
                        ForEach(filteredHistory) { entry in
                            HStack(spacing: 10) {
                                Image(systemName: "clock")
                                    .font(.system(size: 12))
                                    .foregroundStyle(.secondary)

                                VStack(alignment: .leading, spacing: 1) {
                                    Text(entry.title)
                                        .font(.system(size: 12.5, weight: .medium))
                                        .lineLimit(1)
                                    Text(entry.host)
                                        .font(.system(size: 11))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }

                                Spacer()

                                Button {
                                    historyStore.remove(entry)
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 10))
                                        .foregroundStyle(.secondary)
                                }
                                .buttonStyle(.borderless)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(SinkTheme.surfaceCard.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                            .contentShape(Rectangle())
                            .onTapGesture {
                                if let url = entry.url {
                                    coordinator.tabManager.navigateActiveTab(to: url)
                                    coordinator.isBookmarksPresented = false
                                }
                            }
                        }
                    }
                    .padding(10)
                }

                Divider()

                HStack {
                    Text("\(historyStore.entries.count) записей")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Очистить историю", role: .destructive) {
                        historyStore.clearAll()
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11.5, weight: .medium))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }
        }
    }
}
