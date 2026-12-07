import SwiftUI

struct SinkLibraryTabView: View {
    private enum LibraryMode: String, CaseIterable, Identifiable {
        case playlists = "Плейлисты"
        case allTracks = "Все треки"

        var id: String { rawValue }
    }

    @ObservedObject var sink: SinkExtensionController
    @State private var mode: LibraryMode = .playlists
    @State private var searchText = ""
    @State private var selectedPlaylistId: String?

    private var selectedPlaylist: SinkPlaylist? {
        guard let id = selectedPlaylistId else { return nil }
        return sink.library.playlists.first(where: { $0.id == id })
    }

    private var allLibraryTracks: [SinkTrack] {
        sink.library.allTracks
    }

    private var filteredAllTracks: [SinkTrack] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return allLibraryTracks }
        return allLibraryTracks.filter {
            $0.title.lowercased().contains(q) || $0.artist.lowercased().contains(q)
        }
    }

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
                Picker("Раздел медиатеки", selection: $mode) {
                    Text("Плейлисты").tag(LibraryMode.playlists)
                    Text(allLibraryTracks.isEmpty ? "Все треки" : "Все треки (\(allLibraryTracks.count))")
                        .tag(LibraryMode.allTracks)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 6)

                if mode == .allTracks {
                    allTracksListView
                } else {
                    playlistsListView
                }
            }
        }
    }

    private var searchBarSection: some View {
        Section {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                TextField(
                    mode == .allTracks ? "Поиск по всем трекам" : "Поиск по плейлистам и трекам",
                    text: $searchText
                )
                .textInputAutocapitalization(.never)
                if !searchText.isEmpty {
                    Button {
                        searchText = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var playlistsListView: some View {
        List {
            searchBarSection

            if searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !allLibraryTracks.isEmpty {
                Section {
                    Button {
                        mode = .allTracks
                    } label: {
                        HStack(spacing: 12) {
                            ZStack {
                                SinkTheme.brandGradient
                                Image(systemName: "music.note.list")
                                    .font(.headline.weight(.semibold))
                                    .foregroundStyle(SinkTheme.tealSoft)
                            }
                            .frame(width: 46, height: 46)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

                            VStack(alignment: .leading, spacing: 3) {
                                Text("Все треки")
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(.primary)
                                Text("\(allLibraryTracks.count) треков во всей медиатеке")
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

            if filteredPlaylists.isEmpty {
                emptyLibrarySection(title: "Плейлистов пока нет")
            } else {
                Section("Ваши плейлисты (\(filteredPlaylists.count))") {
                    ForEach(filteredPlaylists) { playlist in
                        let tracks = sink.library.tracks(for: playlist)
                        Button {
                            selectedPlaylistId = playlist.id
                        } label: {
                            HStack(spacing: 12) {
                                playlistCover(url: sink.library.coverArtworkURL(for: playlist))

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
                        .contextMenu {
                            if let firstPlayable = tracks.first(where: \.isPlayable) {
                                Button {
                                    sink.playTrack(firstPlayable, in: playlist)
                                    sink.selectedTab = .player
                                } label: {
                                    Label("Слушать с начала", systemImage: "play.fill")
                                }
                                Button {
                                    sink.shufflePlaylist(playlist)
                                    sink.selectedTab = .player
                                } label: {
                                    Label("Перемешать", systemImage: "shuffle")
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

    private var allTracksListView: some View {
        let tracks = filteredAllTracks
        let firstPlayable = tracks.first(where: \.isPlayable)
        let sharedCovers = sink.library.sharedArtworkURLs(for: tracks)
        let totalMinutes = max(0, Int(tracks.reduce(0.0) { $0 + max(0, $1.durationSec) } / 60.0))

        return VStack(spacing: 0) {
            if !tracks.isEmpty {
                HStack(spacing: 10) {
                    Button {
                        guard let firstPlayable else { return }
                        sink.playTrack(firstPlayable, inTracks: tracks)
                        sink.selectedTab = .player
                    } label: {
                        Label("Слушать все", systemImage: "play.fill")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 2)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(SinkTheme.teal)
                    .disabled(firstPlayable == nil)

                    Button {
                        guard firstPlayable != nil else { return }
                        sink.shuffleTracks(tracks)
                        sink.selectedTab = .player
                    } label: {
                        Label("Перемешать", systemImage: "shuffle")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 2)
                    }
                    .buttonStyle(.bordered)
                    .tint(SinkTheme.teal)
                    .disabled(firstPlayable == nil)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
            }

            List {
                searchBarSection

                if tracks.isEmpty {
                    if allLibraryTracks.isEmpty {
                        emptyLibrarySection(title: "Треков пока нет")
                    } else {
                        Section {
                            Text("По запросу «\(searchText)» ничего не найдено")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .center)
                                .padding(.vertical, 16)
                        }
                    }
                } else {
                    Section(
                        totalMinutes > 0
                            ? "Все треки (\(tracks.count) · \(totalMinutes) мин)"
                            : "Все треки (\(tracks.count))"
                    ) {
                        ForEach(tracks) { track in
                            trackRow(
                                track: track,
                                sharedCovers: sharedCovers,
                                onPlay: {
                                    sink.playTrack(track, inTracks: tracks)
                                    sink.selectedTab = .player
                                }
                            )
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollDismissesKeyboard(.interactively)
        }
    }

    private func emptyLibrarySection(title: String) -> some View {
        Section {
            VStack(spacing: 12) {
                SinkWaveGlyph(size: 42, color: SinkTheme.tealBright)
                Text(title)
                    .font(.headline)
                Text("Откройте Spotify, Яндекс Музыку или YouTube в браузере и нажмите «+ В Синк», либо вставьте ссылку во вкладке Импорт.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                HStack(spacing: 10) {
                    Button("Перейти к импорту") {
                        sink.selectedTab = .importLink
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(SinkTheme.teal)

                    Button("Пример") {
                        sink.loadDemoPlaylist()
                    }
                    .buttonStyle(.bordered)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 24)
        }
    }

    private func playlistDetailView(_ playlist: SinkPlaylist) -> some View {
        let tracks = sink.library.tracks(for: playlist)
        let firstPlayable = tracks.first(where: \.isPlayable)
        let sharedCovers = sink.library.sharedArtworkURLs(for: playlist)
        let totalMinutes = max(0, Int(tracks.reduce(0.0) { $0 + max(0, $1.durationSec) } / 60.0))

        return VStack(spacing: 0) {
            HStack {
                Button {
                    selectedPlaylistId = nil
                } label: {
                    Label("Медиатека", systemImage: "chevron.left")
                        .font(.subheadline.weight(.semibold))
                }
                Spacer()
                Text(totalMinutes > 0 ? "\(tracks.count) треков · \(totalMinutes) мин" : "\(tracks.count) треков")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)

            HStack(spacing: 10) {
                Button {
                    guard let firstPlayable else { return }
                    sink.playTrack(firstPlayable, in: playlist)
                    sink.selectedTab = .player
                } label: {
                    Label("Слушать", systemImage: "play.fill")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 2)
                }
                .buttonStyle(.borderedProminent)
                .tint(SinkTheme.teal)
                .disabled(firstPlayable == nil)

                Button {
                    guard firstPlayable != nil else { return }
                    sink.shufflePlaylist(playlist)
                    sink.selectedTab = .player
                } label: {
                    Label("Перемешать", systemImage: "shuffle")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 2)
                }
                .buttonStyle(.bordered)
                .tint(SinkTheme.teal)
                .disabled(firstPlayable == nil)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 10)

            List {
                Section(playlist.name) {
                    ForEach(tracks) { track in
                        trackRow(
                            track: track,
                            sharedCovers: sharedCovers,
                            onPlay: {
                                sink.playTrack(track, in: playlist)
                                sink.selectedTab = .player
                            }
                        )
                    }
                }
            }
            .listStyle(.insetGrouped)
        }
    }

    private func trackRow(
        track: SinkTrack,
        sharedCovers: Set<String>,
        onPlay: @escaping () -> Void
    ) -> some View {
        let isCurrent = sink.player.currentTrackId == track.id
        let rowCoverURL: URL? = {
            if let raw = track.artworkUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
               !raw.isEmpty,
               !sharedCovers.contains(raw),
               let url = URL(string: raw) {
                return url
            }
            if let yt = track.youtubeId?.trimmingCharacters(in: .whitespacesAndNewlines),
               !yt.isEmpty {
                return URL(string: "https://i.ytimg.com/vi/\(yt)/hqdefault.jpg")
            }
            return nil
        }()

        return Button {
            guard track.isPlayable else { return }
            onPlay()
        } label: {
            HStack(spacing: 12) {
                trackRowArtwork(url: rowCoverURL, isCurrent: isCurrent, isPlayable: track.isPlayable)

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

    private func playlistCover(url: URL?) -> some View {
        Group {
            if let url {
                AsyncImage(url: url) { phase in
                    if let img = phase.image {
                        img.resizable().scaledToFill()
                    } else {
                        playlistCoverPlaceholder
                    }
                }
            } else {
                playlistCoverPlaceholder
            }
        }
        .frame(width: 46, height: 46)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private var playlistCoverPlaceholder: some View {
        ZStack {
            SinkTheme.brandGradient
            SinkWaveGlyph(size: 22, color: SinkTheme.tealSoft)
        }
    }

    private func trackRowArtwork(url: URL?, isCurrent: Bool, isPlayable: Bool) -> some View {
        ZStack {
            if let url {
                AsyncImage(url: url) { phase in
                    if let img = phase.image {
                        img.resizable().scaledToFill()
                    } else {
                        SinkTheme.surfaceElevated
                    }
                }
            } else {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(isCurrent ? SinkTheme.tealBright.opacity(0.2) : SinkTheme.surfaceElevated)
            }

            if isCurrent || url == nil || !isPlayable {
                if url != nil {
                    Color.black.opacity(0.42)
                }
                Image(systemName: isCurrent && sink.player.isPlaying ? "waveform" : (isPlayable ? "play.fill" : "slash.circle"))
                    .font(.caption.weight(.bold))
                    .foregroundStyle(url != nil ? .white : (isCurrent ? SinkTheme.teal : (isPlayable ? .primary : .secondary)))
            }
        }
        .frame(width: 38, height: 38)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}
