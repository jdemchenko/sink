import SwiftUI

struct BookmarksHistoryView: View {
    enum SectionTab: String, CaseIterable {
        case bookmarks = "Закладки"
        case history = "История"
    }

    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var bookmarksStore: BookmarksStore
    @ObservedObject var historyStore: HistoryStore
    @Environment(\.dismiss) private var dismiss

    @State private var selectedSection: SectionTab
    @State private var searchText = ""

    init(coordinator: AppCoordinator, initialSection: SectionTab = .bookmarks) {
        self.coordinator = coordinator
        self.bookmarksStore = coordinator.bookmarksStore
        self.historyStore = coordinator.historyStore
        self._selectedSection = State(initialValue: initialSection)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("Раздел", selection: $selectedSection) {
                    ForEach(SectionTab.allCases, id: \.self) { tab in
                        Text(tab.rawValue).tag(tab)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)

                if selectedSection == .bookmarks {
                    bookmarksList
                } else {
                    historyList
                }
            }
            .navigationTitle(selectedSection.rawValue)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $searchText, prompt: "Поиск по названию или адресу")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if selectedSection == .history && !historyStore.entries.isEmpty {
                        Menu("Очистить") {
                            Button("За последний час", role: .destructive) {
                                historyStore.clearLastHour()
                            }
                            Button("Всю историю", role: .destructive) {
                                historyStore.clearAll()
                            }
                        }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                }
            }
        }
    }

    private var bookmarksList: some View {
        let items = bookmarksStore.bookmarks.filter {
            searchText.isEmpty ||
            $0.title.localizedCaseInsensitiveContains(searchText) ||
            $0.urlString.localizedCaseInsensitiveContains(searchText)
        }
        return List {
            if items.isEmpty {
                Text("Закладок не найдено")
                    .foregroundStyle(.secondary)
            } else {
                ForEach(items) { item in
                    Button {
                        if let url = item.url {
                            coordinator.tabManager.load(url: url)
                            dismiss()
                        }
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: item.iconSystemName)
                                .foregroundStyle(SinkTheme.teal)
                                .frame(width: 24)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Text(item.urlString)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            if item.isPinnedQuickDial {
                                Image(systemName: "pin.fill")
                                    .font(.caption2)
                                    .foregroundStyle(SinkTheme.tealBright)
                            }
                        }
                    }
                    .swipeActions(edge: .leading, allowsFullSwipe: true) {
                        if let url = item.url {
                            Button {
                                coordinator.tabManager.createTab(url: url, isPrivate: coordinator.tabManager.isPrivateMode, select: true)
                                dismiss()
                            } label: {
                                Label("В новой вкладке", systemImage: "plus.square")
                            }
                            .tint(SinkTheme.tealBright)
                        }
                    }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) {
                            bookmarksStore.remove(item)
                        } label: {
                            Label("Удалить", systemImage: "trash")
                        }
                        Button {
                            bookmarksStore.togglePin(item)
                        } label: {
                            Label(item.isPinnedQuickDial ? "Открепить" : "На старт", systemImage: "pin")
                        }
                        .tint(SinkTheme.teal)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollDismissesKeyboard(.interactively)
    }

    private var historyList: some View {
        let items = historyStore.entries.filter {
            searchText.isEmpty ||
            $0.title.localizedCaseInsensitiveContains(searchText) ||
            $0.urlString.localizedCaseInsensitiveContains(searchText)
        }
        return List {
            if items.isEmpty {
                Text("История посещений пуста")
                    .foregroundStyle(.secondary)
            } else {
                ForEach(items) { entry in
                    Button {
                        if let url = entry.url {
                            coordinator.tabManager.load(url: url)
                            dismiss()
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(entry.title)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            HStack {
                                Text(entry.url?.host ?? entry.urlString)
                                    .lineLimit(1)
                                Spacer()
                                Text(entry.visitedAt, style: .time)
                            }
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        }
                    }
                    .swipeActions(edge: .leading, allowsFullSwipe: true) {
                        if let url = entry.url {
                            Button {
                                coordinator.tabManager.createTab(url: url, isPrivate: coordinator.tabManager.isPrivateMode, select: true)
                                dismiss()
                            } label: {
                                Label("В новой вкладке", systemImage: "plus.square")
                            }
                            .tint(SinkTheme.tealBright)
                        }
                    }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) {
                            historyStore.remove(entry)
                        } label: {
                            Label("Удалить", systemImage: "trash")
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollDismissesKeyboard(.interactively)
    }
}
