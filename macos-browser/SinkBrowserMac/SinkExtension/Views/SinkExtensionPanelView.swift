import SwiftUI

/// Collapsible right-hand macOS inspector panel for the built-in Синк extension.
struct SinkExtensionPanelView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var sink: SinkExtensionController

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            tabPicker
            Divider()

            Group {
                switch sink.selectedTab {
                case .player:
                    SinkPlayerTabView(coordinator: coordinator, sink: sink)
                case .library:
                    SinkLibraryTabView(coordinator: coordinator, sink: sink)
                case .importLink:
                    SinkImportTabView(coordinator: coordinator, sink: sink)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if sink.selectedTab != .player, let track = sink.currentTrack {
                Divider()
                compactNowPlayingFooter(track: track)
            }
        }
        .background(SinkTheme.surfaceWindow)
        .sheet(isPresented: $sink.isYouTubeSignInPresented) {
            YouTubeSignInSheetView(sink: sink)
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            SinkWaveGlyph(size: 26)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text("Синк")
                        .font(.system(size: 14, weight: .bold))
                    Text("ЛОКАЛЬНО")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(SinkTheme.teal)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(SinkTheme.tealSoft, in: Capsule())
                }
                Text(sink.connectionStatus)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer()

            Button {
                coordinator.openSinkWebAppInTab()
            } label: {
                Image(systemName: "arrow.up.right.square")
                    .font(.system(size: 13))
            }
            .buttonStyle(.borderless)
            .help("Открыть полный веб-интерфейс Синк во вкладке")

            Button {
                sink.reloadSinkWebView()
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 13))
            }
            .buttonStyle(.borderless)
            .help("Перезагрузить движок Синк")

            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    coordinator.isSinkPanelPresented = false
                }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.borderless)
            .help("Скрыть панель Синк (⌘⇧M)")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private var tabPicker: some View {
        Picker("", selection: $sink.selectedTab) {
            ForEach(SinkExtensionController.ExtensionTab.allCases) { tab in
                Label(tab.rawValue, systemImage: tab.icon).tag(tab)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private func compactNowPlayingFooter(track: SinkTrack) -> some View {
        HStack(spacing: 10) {
            SinkCoverThumbnail(url: track.effectiveArtworkURL, size: 34, cornerRadius: 7)

            VStack(alignment: .leading, spacing: 1) {
                Text(track.title)
                    .font(.system(size: 12, weight: .semibold))
                    .lineLimit(1)
                Text(track.artist)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .contentShape(Rectangle())
            .onTapGesture {
                sink.selectedTab = .player
            }

            Spacer()

            Button {
                sink.prevTrack()
            } label: {
                Image(systemName: "backward.fill")
                    .font(.system(size: 12))
            }
            .buttonStyle(.borderless)

            Button {
                sink.togglePlay()
            } label: {
                Image(systemName: sink.player.isPlaying ? "pause.fill" : "play.fill")
                    .font(.system(size: 14))
                    .foregroundStyle(SinkTheme.teal)
            }
            .buttonStyle(.borderless)

            Button {
                sink.nextTrack()
            } label: {
                Image(systemName: "forward.fill")
                    .font(.system(size: 12))
            }
            .buttonStyle(.borderless)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(SinkTheme.surfaceCard)
    }
}

/// Shared track/playlist artwork renderer with automatic fallback to Sink waveform placeholder.
struct SinkCoverThumbnail: View {
    let url: URL?
    var size: CGFloat = 44
    var cornerRadius: CGFloat = 8

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(SinkTheme.ink.opacity(0.85))
            if let url {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let image):
                        image
                            .resizable()
                            .scaledToFill()
                    default:
                        SinkWaveGlyph(size: size * 0.55, color: SinkTheme.tealBright)
                    }
                }
            } else {
                SinkWaveGlyph(size: size * 0.55, color: SinkTheme.tealBright)
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    }
}
