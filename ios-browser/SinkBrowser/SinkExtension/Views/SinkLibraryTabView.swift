import SwiftUI

struct SinkLibraryTabView: View {
    @ObservedObject var sink: SinkExtensionController
    @State private var searchText = ""
    @State private var selectedPlaylist: SinkPlaylist?

    private var filteredPlaylists: [SinkPlaylist] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return sink.library.playlists }
        return sink.library.playlists.filter { pl in
            pl.name.lowercased().contains(q) ||
            sink.library.tracks(for: pl).contains {
                $0.title.lowercased().contains(q) || $0.artist.lowercased().contains(q)
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            if let playlist = selectedPlaylist {
                playlistDetailView(playlist)
            } else {
                playlistsListView
            }
        }
    }

    private var playlistsListView: some View {
        List {
            Section {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.secondary)
                    TextField("Поиск по плейлистам и трекам", text: $searchText)
                        .textInputAutocapitalization(.never)
                }
            }

            if filteredPlaylists.isEmpty {
                Section {
                    VStack(spacing: 12) {
                        SinkWaveGlyph(size: 42, color: SinkTheme.tealBright)
                        Text("Плейлистов пока нет")
                            .font(.headline)
                        Text("Откройте Spotify, Яндекс Музыку или YouTube в браузере и нажмите «+ В Синк», либо вставьте ссылку во вкладке Импорт.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                        Button("Перейти к импорту") {
                            sink.selectedTab = .importLink
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(SinkTheme.teal)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 24)
                }
            } else {
                Section("Ваши плейлисты (\(filteredPlaylists.count))") {
                    ForEach(filteredPlaylists) { playlist in
                        let tracks = sink.library.tracks(for: playlist)
                        Button {
                            selectedPlaylist = playlist
                        } label: {
                            HStack(spacing: 12) {
                                ZStack {
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(SinkTheme.brandGradient)
                                    SinkWaveGlyph(size: 22, color: SinkTheme.tealSoft)
                                }
                                .frame(width: 46, height: 46)

                                VStack(alignment: .leading, spacing: 3) {
                                    Text(playlist.name)
                                        .font(.body.weight(.semibold))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text("\(tracks.count) треков" + (playlist.platform.map { " · \($0)" } ?? ""))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.vertical, 2)
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
    }

    private func playlistDetailView(_ playlist: SinkPlaylist) -> some View {
        let tracks = sink.library.tracks(for: playlist)
        return VStack(spacing: 0) {
            HStack {
                Button {
                    selectedPlaylist = nil
                } label: {
                    Label("Медиатека", systemImage: "chevron.left")
                        .font(.subheadline.weight(.semibold))
                }
                Spacer()
                Button {
                    let playable = tracks.filter(\.isPlayable)
                    if let pick = playable.randomElement() {
                        sink.player.shuffle = true
                        sink.playTrack(pick, in: playlist)
                        sink.selectedTab = .player
                    }
                } label: {
                    Label("Перемешать", systemImage: "shuffle")
                        .font(.subheadline.weight(.semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(SinkTheme.teal)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)

            List {
                Section(playlist.name) {
                    ForEach(tracks) { track in
                        let isCurrent = sink.player.currentTrackId == track.id
                        Button {
                            guard track.isPlayable else { return }
                            sink.playTrack(track, in: playlist)
                            sink.selectedTab = .player
                        } label: {
                            HStack(spacing: 12) {
                                ZStack {
                                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                                        .fill(isCurrent ? SinkTheme.tealBright.opacity(0.2) : SinkTheme.surfaceElevated)
                                    Image(systemName: isCurrent && sink.player.isPlaying ? "waveform" : (track.isPlayable ? "play.fill" : "slash.circle"))
                                        .font(.caption.weight(.bold))
                                        .foregroundStyle(isCurrent ? SinkTheme.teal : (track.isPlayable ? .primary : .secondary))
                                }
                                .frame(width: 36, height: 36)

                                VStack(alignment: .leading, spacing: 2) {
                                    Text(track.title)
                                        .font(.subheadline.weight(isCurrent ? .bold : .medium))
                                        .foregroundStyle(isCurrent ? SinkTheme.teal : .primary)
                                        .lineLimit(1)
                                    Text(track.artist)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }

                                Spacer()

                                Text(track.formattedDuration)
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .disabled(!track.isPlayable)
                    }
                }
            }
            .listStyle(.insetGrouped)
        }
    }
}
