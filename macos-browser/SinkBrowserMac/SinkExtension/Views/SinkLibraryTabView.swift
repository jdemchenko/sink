import SwiftUI

struct SinkLibraryTabView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var sink: SinkExtensionController

    enum Section: String, CaseIterable {
        case playlists = "Плейлисты"
        case tracks = "Все треки"
    }

    @State private var section: Section = .playlists
    @State private var searchText: String = ""
    @State private var selectedPlaylistId: String?

    private var selectedPlaylist: SinkPlaylist? {
        guard let id = selectedPlaylistId else { return nil }
        return sink.library.playlists.first(where: { $0.id == id })
    }

    private var filteredPlaylists: [SinkPlaylist] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return sink.library.playlists }
        return sink.library.playlists.filter { $0.name.lowercased().contains(q) }
    }

    private var filteredAllTracks: [SinkTrack] {
        let tracks = sink.library.allTracks
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return tracks }
        return tracks.filter {
            $0.title.lowercased().contains(q) || $0.artist.lowercased().contains(q)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            if let playlist = selectedPlaylist {
                playlistDetailView(playlist)
            } else {
                libraryHomeView
            }
        }
    }

    private var libraryHomeView: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.secondary)
                        .font(.system(size: 12))
                    TextField("Поиск по медиатеке…", text: $searchText)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12.5))
                    if !searchText.isEmpty {
                        Button {
                            searchText = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.borderless)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 8))
                .overlay(
                    RoundedRectangle(cornerRadius: 8)
                        .stroke(SinkTheme.borderSubtle, lineWidth: 1)
                )
            }
            .padding(.horizontal, 12)
            .padding(.top, 10)

            Picker("", selection: $section) {
                ForEach(Section.allCases, id: \.self) { s in
                    Text(s.rawValue).tag(s)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(.horizontal, 12)

            if sink.library.playlists.isEmpty && sink.library.tracks.isEmpty {
                emptyLibraryView
            } else if section == .playlists {
                playlistsList
            } else {
                allTracksList
            }
        }
    }

    private var playlistsList: some View {
        ScrollView {
            LazyVStack(spacing: 8) {
                ForEach(filteredPlaylists) { playlist in
                    let cover = sink.library.coverArtworkURL(for: playlist)
                    let tracks = sink.library.tracks(for: playlist)
                    HStack(spacing: 10) {
                        SinkCoverThumbnail(url: cover, size: 46, cornerRadius: 8)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(playlist.name)
                                .font(.system(size: 13, weight: .semibold))
                                .lineLimit(1)
                            Text("\(playlist.trackIds.count) треков • \(playlist.platform ?? "Локально")")
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }

                        Spacer()

                        Button {
                            if let first = tracks.first(where: \.isPlayable) ?? tracks.first {
                                sink.playTrack(first, in: playlist)
                            }
                        } label: {
                            Image(systemName: "play.fill")
                                .font(.system(size: 11))
                                .foregroundStyle(.white)
                                .frame(width: 26, height: 26)
                                .background(SinkTheme.teal, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .help("Воспроизвести плейлист")
                    }
                    .padding(8)
                    .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10)
                            .stroke(SinkTheme.borderSubtle, lineWidth: 1)
                    )
                    .contentShape(Rectangle())
                    .onTapGesture {
                        selectedPlaylistId = playlist.id
                    }
                    .contextMenu {
                        Button("Воспроизвести") {
                            if let first = tracks.first(where: \.isPlayable) ?? tracks.first {
                                sink.playTrack(first, in: playlist)
                            }
                        }
                        Button("Перемешать и слушать") {
                            sink.shufflePlaylist(playlist)
                        }
                        Divider()
                        Button("Удалить плейлист", role: .destructive) {
                            sink.deletePlaylist(id: playlist.id)
                        }
                    }
                }
            }
            .padding(12)
        }
    }

    private var allTracksList: some View {
        let items = filteredAllTracks
        let sharedCovers = sink.library.sharedArtworkURLs(for: items)
        return ScrollView {
            LazyVStack(spacing: 4) {
                ForEach(items) { track in
                    trackRow(
                        track: track,
                        hideArtwork: isSharedCover(track, in: sharedCovers),
                        onTap: { sink.playTrack(track, inTracks: items) }
                    )
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
        }
    }

    private func playlistDetailView(_ playlist: SinkPlaylist) -> some View {
        let tracks = sink.library.tracks(for: playlist)
        let cover = sink.library.coverArtworkURL(for: playlist)
        let sharedCovers = sink.library.sharedArtworkURLs(for: playlist)

        return VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button {
                    selectedPlaylistId = nil
                } label: {
                    Label("Плейлисты", systemImage: "chevron.left")
                        .font(.system(size: 12, weight: .medium))
                }
                .buttonStyle(.borderless)
                Spacer()
                Button(role: .destructive) {
                    sink.deletePlaylist(id: playlist.id)
                    selectedPlaylistId = nil
                } label: {
                    Image(systemName: "trash")
                        .font(.system(size: 12))
                }
                .buttonStyle(.borderless)
                .help("Удалить плейлист")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)

            HStack(spacing: 12) {
                SinkCoverThumbnail(url: cover, size: 64, cornerRadius: 10)
                VStack(alignment: .leading, spacing: 4) {
                    Text(playlist.name)
                        .font(.system(size: 15, weight: .bold))
                        .lineLimit(2)
                    Text("\(tracks.count) треков")
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                    HStack(spacing: 8) {
                        Button {
                            if let first = tracks.first(where: \.isPlayable) ?? tracks.first {
                                sink.playTrack(first, in: playlist)
                            }
                        } label: {
                            Label("Слушать", systemImage: "play.fill")
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(SinkTheme.teal)
                        .controlSize(.small)

                        Button {
                            sink.shufflePlaylist(playlist)
                        } label: {
                            Label("Перемешать", systemImage: "shuffle")
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                }
                Spacer()
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 10)

            Divider()

            ScrollView {
                LazyVStack(spacing: 4) {
                    ForEach(tracks) { track in
                        trackRow(
                            track: track,
                            hideArtwork: isSharedCover(track, in: sharedCovers),
                            onTap: { sink.playTrack(track, in: playlist) }
                        )
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
            }
        }
    }

    private func isSharedCover(_ track: SinkTrack, in shared: Set<String>) -> Bool {
        guard let raw = track.artworkUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return false
        }
        return shared.contains(raw)
    }

    private func trackRow(track: SinkTrack, hideArtwork: Bool, onTap: @escaping () -> Void) -> some View {
        let isCurrent = track.id == sink.player.currentTrackId

        return Button(action: onTap) {
            HStack(spacing: 10) {
                SinkCoverThumbnail(url: hideArtwork ? nil : track.effectiveArtworkURL, size: 38, cornerRadius: 6)

                VStack(alignment: .leading, spacing: 2) {
                    Text(track.title)
                        .font(.system(size: 12.5, weight: isCurrent ? .bold : .medium))
                        .foregroundStyle(isCurrent ? SinkTheme.teal : .primary)
                        .lineLimit(1)
                    Text(track.artist)
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Spacer()

                if isCurrent && sink.player.isPlaying {
                    Image(systemName: "waveform")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(SinkTheme.teal)
                } else if track.durationSec > 0 {
                    Text(track.formattedDuration)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: 8)
                    .fill(isCurrent ? SinkTheme.tealSoft : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var emptyLibraryView: some View {
        VStack(spacing: 12) {
            Image(systemName: "music.note.list")
                .font(.system(size: 32))
                .foregroundStyle(.secondary)
            Text("Медиатека пуста")
                .font(.system(size: 15, weight: .semibold))
            Text("Импортируйте трек или плейлист — все данные хранятся в локальной базе SQLite прямо на вашем Mac.")
                .font(.system(size: 12))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            HStack(spacing: 8) {
                Button("Импортировать") {
                    sink.selectedTab = .importLink
                }
                .buttonStyle(.borderedProminent)
                .tint(SinkTheme.teal)

                Button("Демо-плейлист") {
                    sink.loadDemoPlaylist()
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
