import AppKit
import SwiftUI

/// Desktop macOS navigation toolbar & smart Omnibar with Security popover, live autocomplete,
/// `+ В Синк` music link pill, Downloads & Bookmarks popovers, and Sink panel toggle.
struct DesktopToolbarView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var tabManager: TabManager

    @Environment(\.openSettings) private var openSettings
    @FocusState private var isAddressFocused: Bool
    @State private var addressDraft: String = ""
    @State private var showSuggestions: Bool = false

    private var activeTab: BrowserTab? { tabManager.activeTab }
    private var isBookmarked: Bool {
        coordinator.bookmarksStore.isBookmarked(url: activeTab?.url)
    }

    private var suggestions: [(title: String, subtitle: String, url: URL, icon: String)] {
        let q = addressDraft.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return [] }

        var results: [(String, String, URL, String)] = []
        var seen = Set<String>()

        for bm in coordinator.bookmarksStore.bookmarks {
            if (bm.title.lowercased().contains(q) || bm.urlString.lowercased().contains(q)),
               let url = bm.url, seen.insert(url.absoluteString).inserted {
                results.append((bm.title, bm.host, url, "star.fill"))
            }
            if results.count >= 4 { break }
        }
        for entry in coordinator.historyStore.entries {
            if (entry.title.lowercased().contains(q) || entry.urlString.lowercased().contains(q)),
               let url = entry.url, seen.insert(url.absoluteString).inserted {
                results.append((entry.title, entry.host, url, "clock"))
            }
            if results.count >= 8 { break }
        }
        return results
    }

    var body: some View {
        HStack(spacing: 8) {
            navigationButtons
            omnibar
            rightActionButtons
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(SinkTheme.surfaceWindow)
        .onAppear {
            syncDraftFromActiveTab()
        }
        .onChange(of: activeTab?.url) { _, _ in
            if !isAddressFocused {
                syncDraftFromActiveTab()
            }
        }
        .onChange(of: activeTab?.id) { _, _ in
            syncDraftFromActiveTab()
        }
        .onChange(of: coordinator.addressBarFocusTrigger) { _, _ in
            syncDraftFromActiveTab()
            isAddressFocused = true
        }
        .onChange(of: isAddressFocused) { _, focused in
            showSuggestions = focused && !addressDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            if !focused {
                syncDraftFromActiveTab()
            }
        }
    }

    private var navigationButtons: some View {
        HStack(spacing: 4) {
            Button {
                tabManager.goBack()
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 13, weight: .semibold))
                    .frame(width: 26, height: 26)
            }
            .buttonStyle(.borderless)
            .disabled(!(activeTab?.canGoBack ?? false))
            .help("Назад (⌘[)")

            Button {
                tabManager.goForward()
            } label: {
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .frame(width: 26, height: 26)
            }
            .buttonStyle(.borderless)
            .disabled(!(activeTab?.canGoForward ?? false))
            .help("Вперёд (⌘])")

            Button {
                tabManager.reloadOrStop()
            } label: {
                Image(systemName: activeTab?.isLoading == true ? "xmark" : "arrow.clockwise")
                    .font(.system(size: 12.5, weight: .semibold))
                    .frame(width: 26, height: 26)
            }
            .buttonStyle(.borderless)
            .disabled(activeTab?.isStartPage ?? true)
            .help(activeTab?.isLoading == true ? "Остановить загрузку (⌘R)" : "Обновить страницу (⌘R)")

            Button {
                tabManager.returnActiveTabToStartPage()
            } label: {
                Image(systemName: "house")
                    .font(.system(size: 12.5))
                    .frame(width: 26, height: 26)
            }
            .buttonStyle(.borderless)
            .help("Стартовая страница (⌘⇧H)")
        }
    }

    private var omnibar: some View {
        HStack(spacing: 7) {
            // Security lock / shield popover trigger
            Button {
                coordinator.isSecurityPopoverPresented.toggle()
            } label: {
                Image(systemName: securityIconName)
                    .font(.system(size: 12.5))
                    .foregroundStyle(securityIconColor)
                    .frame(width: 22, height: 22)
            }
            .buttonStyle(.borderless)
            .help("Безопасность сайта и приватность")
            .popover(isPresented: $coordinator.isSecurityPopoverPresented, arrowEdge: .bottom) {
                SecurityPopoverView(coordinator: coordinator)
            }

            // Smart URL / search field
            TextField(
                "Введите адрес или запрос (\(coordinator.settings.searchEngine.displayName))…",
                text: $addressDraft
            )
            .textFieldStyle(.plain)
            .font(.system(size: 13))
            .focused($isAddressFocused)
            .onChange(of: addressDraft) { _, newVal in
                if isAddressFocused {
                    showSuggestions = !newVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                }
            }
            .onSubmit {
                submitAddress()
            }
            .popover(isPresented: Binding(
                get: { showSuggestions && !suggestions.isEmpty },
                set: { if !$0 { showSuggestions = false } }
            ), arrowEdge: .bottom) {
                suggestionsPopover
            }

            // Zoom badge when non-100%
            if let tab = activeTab, abs(tab.pageZoom - 1.0) > 0.02 {
                Button {
                    tabManager.resetZoom()
                } label: {
                    Text("\(Int(round(tab.pageZoom * 100)))%")
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.primary.opacity(0.08), in: Capsule())
                }
                .buttonStyle(.plain)
                .help("Сбросить масштаб (⌘0)")
            }

            // One-click "+ В Синк" detected music link pill
            if coordinator.settings.sinkExtensionEnabled,
               coordinator.settings.sinkAutoDetectMusicLinks,
               let detected = activeTab?.detectedMusicLink {
                Button {
                    coordinator.quickImportCurrentTabToSink()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "plus.circle.fill")
                            .font(.system(size: 11))
                        Text("В Синк")
                            .font(.system(size: 11, weight: .semibold))
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(SinkTheme.teal, in: Capsule())
                }
                .buttonStyle(.plain)
                .help("Импортировать \(detected.kindLabel) во встроенный Синк (⌘⇧S)")
            }

            // Bookmark star
            if activeTab?.url != nil {
                Button {
                    coordinator.toggleBookmarkForActiveTab()
                } label: {
                    Image(systemName: isBookmarked ? "star.fill" : "star")
                        .font(.system(size: 12.5))
                        .foregroundStyle(isBookmarked ? SinkTheme.warning : .secondary)
                }
                .buttonStyle(.borderless)
                .help(isBookmarked ? "Удалить из закладок (⌘D)" : "Добавить в закладки (⌘D)")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(SinkTheme.surfaceCard)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(
                    isAddressFocused
                        ? (tabManager.isPrivateMode ? SinkTheme.privatePurple : SinkTheme.teal)
                        : SinkTheme.borderSubtle,
                    lineWidth: isAddressFocused ? 1.5 : 1
                )
        )
    }

    private var suggestionsPopover: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(suggestions.enumerated()), id: \.offset) { _, item in
                Button {
                    showSuggestions = false
                    isAddressFocused = false
                    tabManager.navigateActiveTab(to: item.url)
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: item.icon)
                            .font(.system(size: 11))
                            .foregroundStyle(item.icon == "star.fill" ? SinkTheme.warning : .secondary)
                            .frame(width: 16)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(item.title)
                                .font(.system(size: 12.5, weight: .medium))
                                .lineLimit(1)
                            Text(item.subtitle)
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer()
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.vertical, 6)
        .frame(width: 440)
    }

    private var rightActionButtons: some View {
        HStack(spacing: 6) {
            // Bookmarks & History popover
            Button {
                coordinator.isBookmarksPresented.toggle()
            } label: {
                Image(systemName: "book")
                    .font(.system(size: 13))
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.borderless)
            .help("Закладки и история (⌘⇧B)")
            .popover(isPresented: $coordinator.isBookmarksPresented, arrowEdge: .bottom) {
                BookmarksHistoryView(coordinator: coordinator)
            }

            // Downloads popover with active counter badge
            Button {
                coordinator.isDownloadsPresented.toggle()
            } label: {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: "arrow.down.circle")
                        .font(.system(size: 13.5))
                        .frame(width: 28, height: 28)
                    if coordinator.downloadManager.activeCount > 0 {
                        Text("\(coordinator.downloadManager.activeCount)")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 4)
                            .background(SinkTheme.teal, in: Capsule())
                            .offset(x: 3, y: -2)
                    }
                }
            }
            .buttonStyle(.borderless)
            .help("Загрузки (⌘⌥L)")
            .popover(isPresented: $coordinator.isDownloadsPresented, arrowEdge: .bottom) {
                DownloadsView(coordinator: coordinator)
            }

            // Built-in Sink Extension drawer toggle button
            if coordinator.settings.sinkExtensionEnabled {
                Button {
                    withAnimation(.easeInOut(duration: 0.18)) {
                        coordinator.toggleSinkPanel()
                    }
                } label: {
                    HStack(spacing: 5) {
                        SinkWaveGlyph(
                            size: 18,
                            color: coordinator.sinkExtension.player.isPlaying || coordinator.isSinkPanelPresented
                                ? SinkTheme.teal
                                : .secondary
                        )
                        Text("Синк")
                            .font(.system(size: 12, weight: .semibold))
                        if coordinator.sinkExtension.player.isPlaying {
                            Circle()
                                .fill(SinkTheme.teal)
                                .frame(width: 6, height: 6)
                        }
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(
                        coordinator.isSinkPanelPresented ? SinkTheme.tealSoft : SinkTheme.surfaceCard,
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .stroke(
                                coordinator.isSinkPanelPresented ? SinkTheme.teal.opacity(0.5) : SinkTheme.borderSubtle,
                                lineWidth: 1
                            )
                    )
                }
                .buttonStyle(.plain)
                .help("Панель встроенного расширения Синк (⌘⇧M)")
            }

            // Settings window button
            Button {
                openSettings()
            } label: {
                Image(systemName: "gearshape")
                    .font(.system(size: 13))
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.borderless)
            .help("Настройки (⌘,)")
        }
    }

    private var securityIconName: String {
        guard let tab = activeTab, let url = tab.url else {
            return tabManager.isPrivateMode ? "eyeglasses" : "magnifyingglass"
        }
        if url.scheme?.lowercased() == "https" && tab.hasOnlySecureContent {
            return "lock.shield.fill"
        }
        if let host = url.host?.lowercased(), host == "127.0.0.1" || host == "localhost" {
            return "desktopcomputer"
        }
        return "exclamationmark.shield"
    }

    private var securityIconColor: Color {
        guard let tab = activeTab, let url = tab.url else {
            return tabManager.isPrivateMode ? SinkTheme.privatePurple : .secondary
        }
        if url.scheme?.lowercased() == "https" && tab.hasOnlySecureContent {
            return SinkTheme.teal
        }
        if let host = url.host?.lowercased(), host == "127.0.0.1" || host == "localhost" {
            return SinkTheme.teal
        }
        return SinkTheme.warning
    }

    private func syncDraftFromActiveTab() {
        addressDraft = activeTab?.url?.absoluteString ?? ""
    }

    private func submitAddress() {
        let trimmed = addressDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        showSuggestions = false
        isAddressFocused = false
        tabManager.navigateActiveTab(to: trimmed)
    }
}
