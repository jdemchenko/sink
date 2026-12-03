import SwiftUI

struct StartPageView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var bookmarksStore: BookmarksStore
    @ObservedObject var historyStore: HistoryStore
    @ObservedObject var sinkExtension: SinkExtensionController

    @State private var searchQuery: String = ""

    init(coordinator: AppCoordinator) {
        self.coordinator = coordinator
        self.bookmarksStore = coordinator.bookmarksStore
        self.historyStore = coordinator.historyStore
        self.sinkExtension = coordinator.sinkExtension
    }

    private var isPrivate: Bool {
        coordinator.tabManager.isPrivateMode
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 26) {
                heroHeader
                searchBox
                if coordinator.settings.sinkExtensionEnabled && !isPrivate {
                    sinkExtensionCard
                }
                quickDialSection
                liveStatsSection
                if !isPrivate && !historyStore.entries.isEmpty {
                    recentHistorySection
                }
            }
            .frame(maxWidth: 880)
            .padding(.horizontal, 32)
            .padding(.vertical, 36)
            .frame(maxWidth: .infinity)
        }
        .background(
            LinearGradient(
                colors: isPrivate
                    ? [SinkTheme.privatePurple.opacity(0.12), SinkTheme.surfaceWindow]
                    : [SinkTheme.teal.opacity(0.08), SinkTheme.surfaceWindow],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }

    private var heroHeader: some View {
        VStack(spacing: 10) {
            HStack(spacing: 12) {
                SinkWaveGlyph(size: 42, color: isPrivate ? SinkTheme.privatePurple : SinkTheme.teal)
                VStack(alignment: .leading, spacing: 2) {
                    Text(isPrivate ? "Приватное окно" : "Синк Браузер")
                        .font(.system(size: 26, weight: .bold, design: .rounded))
                    Text(
                        isPrivate
                            ? "История, cookies и кэш удаляются при закрытии вкладок"
                            : "Нативный браузер для macOS с фоновым аудио и встроенным Синк"
                    )
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var searchBox: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(.secondary)
                .font(.system(size: 15))
            TextField("Поиск в \(coordinator.settings.searchEngine.displayName) или ввод адреса…", text: $searchQuery)
                .textFieldStyle(.plain)
                .font(.system(size: 15))
                .onSubmit {
                    submitSearch()
                }
            if !searchQuery.isEmpty {
                Button("Перейти") {
                    submitSearch()
                }
                .buttonStyle(.borderedProminent)
                .tint(isPrivate ? SinkTheme.privatePurple : SinkTheme.teal)
                .controlSize(.small)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(SinkTheme.borderSubtle, lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.06), radius: 10, y: 4)
        .frame(maxWidth: 640)
    }

    private var sinkExtensionCard: some View {
        HStack(spacing: 16) {
            if let track = sinkExtension.currentTrack {
                SinkCoverThumbnail(url: track.effectiveArtworkURL, size: 60, cornerRadius: 12)
            } else {
                SinkWaveGlyph(size: 56)
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text("Встроенный Синк")
                        .font(.system(size: 15, weight: .bold))
                    Text("127.0.0.1:\(SinkEmbeddedServer.shared.port)")
                        .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(SinkTheme.teal)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(SinkTheme.tealSoft, in: Capsule())
                }

                if let track = sinkExtension.currentTrack {
                    Text("\(track.title) — \(track.artist)")
                        .font(.system(size: 13))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } else {
                    Text("Плейлистов: \(sinkExtension.library.playlists.count) • Треков: \(sinkExtension.library.tracks.count) • Локальная база SQLite")
                        .font(.system(size: 12.5))
                        .foregroundStyle(.secondary)
                }
            }

            Spacer()

            HStack(spacing: 8) {
                if sinkExtension.hasActiveTrack {
                    Button {
                        sinkExtension.togglePlay()
                    } label: {
                        Image(systemName: sinkExtension.player.isPlaying ? "pause.fill" : "play.fill")
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(SinkTheme.teal)
                    .help("Пауза / Воспроизведение")
                }

                Button("Медиатека") {
                    coordinator.openSinkPanel(tab: .library)
                }
                .buttonStyle(.bordered)

                Button("Импорт") {
                    coordinator.openSinkPanel(tab: .importLink)
                }
                .buttonStyle(.bordered)

                Button {
                    coordinator.openSinkWebAppInTab()
                } label: {
                    Image(systemName: "arrow.up.right.square")
                }
                .buttonStyle(.bordered)
                .help("Открыть полный веб-интерфейс Синк во вкладке")
            }
        }
        .padding(16)
        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(SinkTheme.teal.opacity(0.28), lineWidth: 1)
        )
    }

    private var quickDialSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Быстрый доступ")
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(.secondary)

            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: 126, maximum: 160), spacing: 12)],
                spacing: 12
            ) {
                ForEach(bookmarksStore.quickDialItems) { item in
                    Button {
                        if let url = item.url {
                            coordinator.tabManager.navigateActiveTab(to: url)
                        }
                    } label: {
                        VStack(spacing: 8) {
                            ZStack {
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .fill(quickDialColor(for: item).opacity(0.15))
                                    .frame(width: 44, height: 44)
                                Text(String(item.title.prefix(1)).uppercased())
                                    .font(.system(size: 18, weight: .bold, design: .rounded))
                                    .foregroundStyle(quickDialColor(for: item))
                            }
                            Text(item.title)
                                .font(.system(size: 12.5, weight: .medium))
                                .lineLimit(1)
                            Text(item.host)
                                .font(.system(size: 10.5))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .padding(.horizontal, 8)
                        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .stroke(SinkTheme.borderSubtle, lineWidth: 1)
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var liveStatsSection: some View {
        HStack(spacing: 12) {
            statTile(
                icon: "waveform",
                color: SinkTheme.teal,
                title: "Фоновое аудио",
                value: coordinator.settings.backgroundAudioEnabled ? "Активно" : "Выкл",
                subtitle: coordinator.activityManager.isActivityHeld ? "App Nap отключён" : "Обычный режим"
            )
            statTile(
                icon: "lock.shield.fill",
                color: SinkTheme.success,
                title: "HTTPS-First",
                value: "\(coordinator.httpsUpgradesCount)",
                subtitle: coordinator.settings.httpsFirstEnabled ? "Авто-обновлений до HTTPS" : "Отключено"
            )
            statTile(
                icon: "shield.lefthalf.filled",
                color: SinkTheme.privatePurple,
                title: "Блокировщик",
                value: "\(coordinator.blockedAdsCount)",
                subtitle: coordinator.settings.trackerBlockingEnabled ? "Реклама и трекеры" : "Отключено"
            )
        }
    }

    private func statTile(icon: String, color: Color, title: String, value: String, subtitle: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 18))
                .foregroundStyle(color)
                .frame(width: 36, height: 36)
                .background(color.opacity(0.14), in: RoundedRectangle(cornerRadius: 10))

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(.secondary)
                Text(value)
                    .font(.system(size: 16, weight: .bold))
                Text(subtitle)
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer()
        }
        .padding(12)
        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(SinkTheme.borderSubtle, lineWidth: 1)
        )
    }

    private var recentHistorySection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Недавние сайты")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(.secondary)
                Spacer()
                Button("Вся история") {
                    coordinator.isBookmarksPresented = true
                }
                .buttonStyle(.link)
                .font(.system(size: 12))
            }

            VStack(spacing: 4) {
                ForEach(historyStore.entries.prefix(5)) { entry in
                    Button {
                        if let url = entry.url {
                            coordinator.tabManager.navigateActiveTab(to: url)
                        }
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "clock")
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                            Text(entry.title)
                                .font(.system(size: 13, weight: .medium))
                                .lineLimit(1)
                            Spacer()
                            Text(entry.host)
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 9))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func quickDialColor(for item: BookmarkItem) -> Color {
        let host = item.host.lowercased()
        if host.contains("youtube") { return .red }
        if host.contains("yandex") { return .orange }
        if host.contains("spotify") { return .green }
        if host.contains("github") { return .primary }
        return SinkTheme.teal
    }

    private func submitSearch() {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        coordinator.tabManager.navigateActiveTab(to: trimmed)
        searchQuery = ""
    }
}
