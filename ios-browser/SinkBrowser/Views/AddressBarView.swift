import SwiftUI
import UIKit

struct AddressBarView: View {
    @ObservedObject var tab: BrowserTab
    @ObservedObject var coordinator: AppCoordinator
    @Binding var addressText: String
    @Binding var isEditing: Bool

    @FocusState private var fieldFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                // HTTPS / Privacy / Site Controls button
                if !isEditing {
                    Button {
                        coordinator.isSecurityPopoverPresented = true
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: securityIcon)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(securityColor)
                            if tab.isPrivate {
                                Text("Инкогнито")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(SinkTheme.privatePurple)
                            }
                        }
                        .padding(.leading, 4)
                    }
                    .accessibilityLabel("Безопасность и настройки сайта")
                }

                // Main Omnibar Field — calm domain display at rest, full URL editor on tap
                HStack(spacing: 6) {
                    if isEditing {
                        Image(systemName: "magnifyingglass")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)

                        TextField(
                            tab.isPrivate ? "Приватный поиск или адрес" : "Поиск или адрес сайта",
                            text: $addressText
                        )
                        .font(.subheadline)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.webSearch)
                        .submitLabel(.go)
                        .focused($fieldFocused)
                        .onAppear {
                            if isEditing {
                                DispatchQueue.main.async {
                                    fieldFocused = true
                                }
                            }
                        }
                        .onSubmit {
                            let input = addressText
                            isEditing = false
                            fieldFocused = false
                            coordinator.tabManager.load(input: input, in: tab)
                        }
                        .onChange(of: fieldFocused) { focused in
                            if !focused && isEditing {
                                withAnimation(.easeOut(duration: 0.16)) {
                                    isEditing = false
                                }
                            }
                        }

                        if !addressText.isEmpty {
                            Button {
                                addressText = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            .accessibilityLabel("Очистить адрес")
                        }
                    } else {
                        Button {
                            addressText = tab.url?.absoluteString ?? ""
                            withAnimation(.easeOut(duration: 0.16)) {
                                isEditing = true
                            }
                            DispatchQueue.main.async {
                                fieldFocused = true
                            }
                        } label: {
                            HStack(spacing: 6) {
                                if tab.isStartPage {
                                    Text(tab.isPrivate ? "Приватный поиск или адрес" : "Поиск в \(coordinator.settings.searchEngine.displayName) или адрес")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                } else {
                                    Text(tab.displayHost)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                }
                                Spacer(minLength: 0)
                            }
                            .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(tab.isStartPage ? "Поиск или адрес сайта" : "Адрес: \(tab.displayHost)")
                    }
                }
                .frame(maxWidth: .infinity)
                .onChange(of: isEditing) { editing in
                    if fieldFocused != editing {
                        fieldFocused = editing
                    }
                }

                // Right action inside omnibar
                if isEditing {
                    Button("Отмена") {
                        isEditing = false
                        fieldFocused = false
                        addressText = tab.url?.absoluteString ?? ""
                    }
                    .font(.subheadline.weight(.medium))
                } else {
                    HStack(spacing: 6) {
                        // Built-in Sink Extension auto-detection pill for Spotify / Yandex / YouTube
                        if coordinator.settings.detectMusicLinksInOmnibar,
                           let detected = tab.detectedMusicLink {
                            Button {
                                coordinator.openSinkExtensionAndImport(urlString: detected.url.absoluteString)
                            } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: "plus.circle.fill")
                                        .font(.caption2.weight(.bold))
                                    Text("В Синк")
                                        .font(.caption2.weight(.bold))
                                }
                                .foregroundStyle(.white)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .background(SinkTheme.tealGradient, in: Capsule())
                            }
                            .accessibilityLabel("Импортировать ссылку в Синк")
                        }

                        if !tab.isStartPage {
                            Button {
                                if tab.isLoading {
                                    tab.webView?.stopLoading()
                                } else {
                                    tab.webView?.reload()
                                }
                            } label: {
                                Image(systemName: tab.isLoading ? "xmark" : "arrow.clockwise")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                    .frame(width: 26, height: 26)
                            }
                            .accessibilityLabel(tab.isLoading ? "Остановить загрузку" : "Обновить страницу")
                        }
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(tab.isPrivate ? SinkTheme.privatePurple.opacity(0.14) : Color(uiColor: .secondarySystemBackground))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(
                                isEditing ? SinkTheme.tealBright : Color.primary.opacity(0.08),
                                lineWidth: isEditing ? 1.5 : 1
                            )
                    )
            )
            .padding(.horizontal, 12)
            .padding(.vertical, 8)

            // Progress bar
            if tab.isLoading && tab.estimatedProgress > 0 && tab.estimatedProgress < 1 {
                GeometryReader { geo in
                    Rectangle()
                        .fill(SinkTheme.tealGradient)
                        .frame(width: geo.size.width * tab.estimatedProgress, height: 2.5)
                        .animation(.linear(duration: 0.15), value: tab.estimatedProgress)
                }
                .frame(height: 2.5)
            } else {
                Divider()
            }
        }
        .background(.bar)
    }

    private var securityIcon: String {
        if tab.isPrivate { return "eye.slash.fill" }
        if tab.isStartPage { return "shield.lefthalf.filled" }
        return tab.isSecureHTTPS ? "lock.fill" : "exclamationmark.triangle.fill"
    }

    private var securityColor: Color {
        if tab.isPrivate { return SinkTheme.privatePurple }
        if tab.isStartPage { return SinkTheme.tealBright }
        return tab.isSecureHTTPS ? SinkTheme.teal : SinkTheme.warning
    }
}

struct OmnibarSuggestionsOverlay: View {
    let query: String
    @ObservedObject var coordinator: AppCoordinator
    let onSelectURL: (URL) -> Void
    let onSearchQuery: (String) -> Void
    let onDismiss: () -> Void

    private var trimmed: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var looksLikeURL: Bool {
        guard !trimmed.isEmpty, !trimmed.contains(" ") else { return false }
        let lower = trimmed.lowercased()
        return lower.hasPrefix("http://") || lower.hasPrefix("https://") || trimmed.contains(".")
    }

    private var matchingBookmarks: [BookmarkItem] {
        guard !trimmed.isEmpty else {
            return Array(coordinator.bookmarksStore.quickDialItems.prefix(4))
        }
        let q = trimmed.lowercased()
        return Array(
            coordinator.bookmarksStore.bookmarks
                .filter { $0.title.lowercased().contains(q) || $0.urlString.lowercased().contains(q) }
                .prefix(4)
        )
    }

    private var matchingHistory: [HistoryEntry] {
        guard !trimmed.isEmpty else {
            return Array(coordinator.historyStore.entries.prefix(5))
        }
        let q = trimmed.lowercased()
        return Array(
            coordinator.historyStore.entries
                .filter { $0.title.lowercased().contains(q) || $0.urlString.lowercased().contains(q) }
                .prefix(5)
        )
    }

    var body: some View {
        List {
            if trimmed.isEmpty && (UIPasteboard.general.hasURLs || UIPasteboard.general.hasStrings) {
                Section {
                    Button {
                        if let raw = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
                           !raw.isEmpty {
                            onSearchQuery(raw)
                        }
                    } label: {
                        Label("Вставить и перейти", systemImage: "doc.on.clipboard")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(SinkTheme.teal)
                    }
                }
            }

            if !trimmed.isEmpty {
                Section {
                    if looksLikeURL {
                        Button {
                            onSearchQuery(trimmed)
                        } label: {
                            Label("Перейти на «\(trimmed)»", systemImage: "globe")
                                .font(.subheadline.weight(.medium))
                        }
                    }

                    Button {
                        if looksLikeURL, let searchURL = coordinator.settings.searchEngine.searchURL(for: trimmed) {
                            onSelectURL(searchURL)
                        } else {
                            onSearchQuery(trimmed)
                        }
                    } label: {
                        Label("Искать «\(trimmed)» в \(coordinator.settings.searchEngine.displayName)", systemImage: "magnifyingglass")
                    }

                    if let url = URL(string: trimmed), let detected = MusicLinkDetector.detect(url: url) {
                        Button {
                            onDismiss()
                            coordinator.openSinkExtensionAndImport(urlString: detected.url.absoluteString)
                        } label: {
                            Label("Импортировать в Синк (\(detected.kindLabel))", systemImage: "waveform.badge.plus")
                                .foregroundStyle(SinkTheme.teal)
                        }
                    }
                }
            }

            if !matchingBookmarks.isEmpty {
                Section("Закладки") {
                    ForEach(matchingBookmarks) { item in
                        Button {
                            if let url = item.url { onSelectURL(url) }
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: item.iconSystemName)
                                    .foregroundStyle(SinkTheme.tealBright)
                                    .frame(width: 20)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.title)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text(item.urlString)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }
                        }
                    }
                }
            }

            if !matchingHistory.isEmpty {
                Section("Недавние страницы") {
                    ForEach(matchingHistory) { entry in
                        Button {
                            if let url = entry.url { onSelectURL(url) }
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "clock")
                                    .foregroundStyle(.secondary)
                                    .frame(width: 20)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(entry.title)
                                        .font(.subheadline)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text(entry.urlString)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollDismissesKeyboard(.interactively)
    }
}
