import SwiftUI

struct StartPageView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var settings: BrowserSettings
    @ObservedObject var bookmarks: BookmarksStore
    @ObservedObject var history: HistoryStore
    @ObservedObject var sink: SinkExtensionController

    init(coordinator: AppCoordinator) {
        self.coordinator = coordinator
        self.settings = coordinator.settings
        self.bookmarks = coordinator.bookmarksStore
        self.history = coordinator.historyStore
        self.sink = coordinator.sinkExtension
    }

    private let columns = [
        GridItem(.adaptive(minimum: 74, maximum: 92), spacing: 14)
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                // Header
                HStack(alignment: .center) {
                    HStack(spacing: 10) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(SinkTheme.brandGradient)
                            SinkWaveGlyph(size: 24, color: SinkTheme.tealSoft)
                        }
                        .frame(width: 40, height: 40)

                        VStack(alignment: .leading, spacing: 2) {
                            Text("Синк Браузер")
                                .font(.title3.weight(.bold))
                            Text(coordinator.tabManager.isPrivateMode
                                 ? "Приватный режим · история не сохраняется"
                                 : "Быстрый веб + встроенная музыка")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Button {
                        coordinator.isSettingsPresented = true
                    } label: {
                        Image(systemName: "slider.horizontal.3")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 36, height: 36)
                            .background(SinkTheme.surfaceCard, in: Circle())
                    }
                }

                // Built-in Sink Extension Card
                sinkFeatureCard

                // Quick Dial Favorites Grid
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Text("Избранное")
                            .font(.headline)
                        Spacer()
                        Button("Все закладки") {
                            coordinator.openBookmarks()
                        }
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(SinkTheme.teal)
                    }

                    LazyVGrid(columns: columns, spacing: 16) {
                        ForEach(bookmarks.quickDialItems) { item in
                            Button {
                                if item.title == "Синк" ||
                                    item.urlString.lowercased().contains("127.0.0.1") ||
                                    BrowserSettings.isBlockedLegacyRemoteHost(item.urlString) {
                                    coordinator.openSinkExtension(tab: sink.hasActiveTrack ? .player : .library)
                                } else if let url = item.url {
                                    coordinator.tabManager.load(url: url)
                                }
                            } label: {
                                VStack(spacing: 8) {
                                    ZStack {
                                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                                            .fill(SinkTheme.surfaceCard)
                                            .shadow(color: .black.opacity(0.05), radius: 5, y: 2)
                                        Image(systemName: item.iconSystemName)
                                            .font(.title3.weight(.semibold))
                                            .foregroundStyle(SinkTheme.teal)
                                    }
                                    .frame(width: 58, height: 58)

                                    Text(item.title)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                // Privacy & Background Audio Live Status
                HStack(spacing: 12) {
                    statTile(
                        icon: "lock.shield.fill",
                        tint: SinkTheme.tealBright,
                        value: settings.backgroundAudioEnabled ? "Активен" : "Выкл",
                        label: "Фоновый звук"
                    ) {
                        coordinator.isSettingsPresented = true
                    }

                    statTile(
                        icon: "checkmark.shield.fill",
                        tint: SinkTheme.skyGlow,
                        value: "\(settings.httpsUpgradesCount)",
                        label: "HTTPS-защит"
                    ) {
                        coordinator.isSettingsPresented = true
                    }

                    statTile(
                        icon: "hand.raised.fill",
                        tint: SinkTheme.privatePurple,
                        value: "\(settings.blockedTrackersCount)",
                        label: "Блокировок"
                    ) {
                        coordinator.isSettingsPresented = true
                    }
                }

                // Recent History
                if !coordinator.tabManager.isPrivateMode && !history.entries.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("Недавние сайты")
                                .font(.headline)
                            Spacer()
                            Button("История") {
                                coordinator.openHistory()
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(SinkTheme.teal)
                        }

                        VStack(spacing: 0) {
                            ForEach(Array(history.entries.prefix(4).enumerated()), id: \.element.id) { idx, entry in
                                Button {
                                    if let url = entry.url {
                                        coordinator.tabManager.load(url: url)
                                    }
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "globe")
                                            .foregroundStyle(.secondary)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(entry.title)
                                                .font(.subheadline.weight(.medium))
                                                .foregroundStyle(.primary)
                                                .lineLimit(1)
                                            Text(entry.url?.host ?? entry.urlString)
                                                .font(.caption2)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                        Spacer()
                                        Image(systemName: "arrow.up.left")
                                            .font(.caption2)
                                            .foregroundStyle(.tertiary)
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 10)
                                }
                                .buttonStyle(.plain)

                                if idx < min(3, history.entries.count - 1) {
                                    Divider().padding(.leading, 40)
                                }
                            }
                        }
                        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    }
                }
            }
            .padding(16)
        }
        .background(SinkTheme.surfaceGrouped)
    }

    private var sinkFeatureCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                HStack(spacing: 7) {
                    SinkWaveGlyph(size: 20, color: SinkTheme.tealSoft)
                    Text("Встроенный Синк")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.white)
                }
                Spacer()
                Text(settings.backgroundAudioEnabled ? "Фон: ВКЛ" : "Фон: ВЫКЛ")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(SinkTheme.ink)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(SinkTheme.tealSoft, in: Capsule())
            }

            if let track = sink.currentTrack {
                HStack(spacing: 12) {
                    Button {
                        coordinator.openSinkExtension(tab: .player)
                    } label: {
                        HStack(spacing: 10) {
                            Group {
                                if let artURL = track.effectiveArtworkURL {
                                    AsyncImage(url: artURL) { phase in
                                        if let img = phase.image {
                                            img.resizable().scaledToFill()
                                        } else {
                                            SinkTheme.inkSoft
                                        }
                                    }
                                } else {
                                    ZStack {
                                        SinkTheme.inkSoft
                                        SinkWaveGlyph(size: 20, color: SinkTheme.tealSoft)
                                    }
                                }
                            }
                            .frame(width: 44, height: 44)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

                            VStack(alignment: .leading, spacing: 2) {
                                Text(track.title)
                                    .font(.headline)
                                    .foregroundStyle(.white)
                                    .lineLimit(1)
                                Text(track.artist)
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.75))
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    HStack(spacing: 6) {
                        Button {
                            sink.togglePlay()
                        } label: {
                            Image(systemName: sink.player.isPlaying ? "pause.fill" : "play.fill")
                                .font(.body.weight(.bold))
                                .foregroundStyle(SinkTheme.ink)
                                .frame(width: 38, height: 38)
                                .background(SinkTheme.tealSoft, in: Circle())
                        }
                        .accessibilityLabel(sink.player.isPlaying ? "Пауза" : "Играть")

                        Button {
                            sink.nextTrack()
                        } label: {
                            Image(systemName: "forward.end.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.white.opacity(0.9))
                                .frame(width: 34, height: 38)
                                .background(.white.opacity(0.14), in: Circle())
                        }
                        .accessibilityLabel("Следующий трек")
                    }
                }
            } else {
                Text("Импортируйте плейлисты Spotify, Яндекс Музыки или YouTube и слушайте музыку в фоне, не выходя из браузера.")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.8))
            }

            HStack(spacing: 10) {
                Button {
                    coordinator.openSinkExtension(tab: .library)
                } label: {
                    Label("Медиатека", systemImage: "music.note.list")
                        .font(.caption.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .foregroundStyle(.white)
                }

                Button {
                    coordinator.openSinkExtension(tab: .importLink)
                } label: {
                    Label("Импорт ссылки", systemImage: "link.badge.plus")
                        .font(.caption.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(SinkTheme.tealBright, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .foregroundStyle(.white)
                }
            }
        }
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(SinkTheme.brandGradient)
                .overlay(
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .strokeBorder(SinkTheme.tealBright.opacity(0.35), lineWidth: 1)
                )
        )
    }

    private func statTile(icon: String, tint: Color, value: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: icon)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(tint)
                Text(value)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.primary)
                Text(label)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
    }
}
