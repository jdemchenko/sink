import SwiftUI

/// Docked desktop mini-player bar at the bottom of the browser viewport so Sink controls
/// stay one click away even while the right-hand Sink panel is closed.
struct SinkMiniPlayerBar: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var sink: SinkExtensionController

    var body: some View {
        if let track = sink.currentTrack {
            let progress = track.durationSec > 0
                ? min(1, max(0, sink.player.positionSec / track.durationSec))
                : 0

            VStack(spacing: 0) {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Rectangle()
                            .fill(Color.primary.opacity(0.08))
                        Rectangle()
                            .fill(SinkTheme.teal)
                            .frame(width: geo.size.width * progress)
                    }
                }
                .frame(height: 2.5)

                HStack(spacing: 12) {
                    SinkCoverThumbnail(url: track.effectiveArtworkURL, size: 36, cornerRadius: 7)

                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 6) {
                            Text(track.title)
                                .font(.system(size: 12.5, weight: .semibold))
                                .lineLimit(1)
                            if sink.player.isPlaying {
                                Image(systemName: "waveform")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(SinkTheme.teal)
                            }
                        }
                        Text(track.artist)
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .contentShape(Rectangle())
                    .onTapGesture {
                        coordinator.openSinkPanel(tab: .player)
                    }

                    Spacer()

                    HStack(spacing: 12) {
                        Button {
                            sink.prevTrack()
                        } label: {
                            Image(systemName: "backward.fill")
                                .font(.system(size: 13))
                        }
                        .buttonStyle(.borderless)
                        .help("Предыдущий трек")

                        Button {
                            sink.togglePlay()
                        } label: {
                            Image(systemName: sink.player.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                                .font(.system(size: 24))
                                .foregroundStyle(SinkTheme.teal)
                        }
                        .buttonStyle(.borderless)
                        .help("Пауза / Воспроизведение")

                        Button {
                            sink.nextTrack()
                        } label: {
                            Image(systemName: "forward.fill")
                                .font(.system(size: 13))
                        }
                        .buttonStyle(.borderless)
                        .help("Следующий трек")
                    }

                    Divider()
                        .frame(height: 20)

                    Button {
                        coordinator.openSinkPanel(tab: .player)
                    } label: {
                        Label("Плеер", systemImage: "sidebar.right")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Button {
                        if sink.player.isPlaying {
                            sink.togglePlay()
                        }
                        coordinator.settings.sinkMiniPlayerVisible = false
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.borderless)
                    .help("Скрыть мини-плеер")
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(.ultraThinMaterial)
            }
        }
    }
}
