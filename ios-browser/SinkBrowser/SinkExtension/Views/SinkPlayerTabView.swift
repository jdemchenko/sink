import SwiftUI

struct SinkPlayerTabView: View {
    @ObservedObject var sink: SinkExtensionController
    let backgroundAudioEnabled: Bool
    let onOpenSettings: () -> Void

    @State private var isScrubbing = false
    @State private var draftPosition: Double = 0

    private var track: SinkTrack? { sink.currentTrack }
    private var duration: Double { max(1, track?.durationSec ?? 0) }
    private var displayedPos: Double { isScrubbing ? draftPosition : sink.player.positionSec }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                backgroundStatusBanner

                artworkHero

                VStack(spacing: 6) {
                    Text(track?.title ?? "Ничего не играет")
                        .font(.title3.weight(.bold))
                        .multilineTextAlignment(.center)
                        .lineLimit(2)

                    Text(track?.artist ?? "Откройте трек в Медиатеке или импортируйте ссылку")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                }
                .padding(.horizontal, 16)

                // Interactive Scrubber
                VStack(spacing: 4) {
                    Slider(
                        value: Binding(
                            get: { min(displayedPos, duration) },
                            set: { val in
                                isScrubbing = true
                                draftPosition = val
                            }
                        ),
                        in: 0...duration,
                        onEditingChanged: { editing in
                            if !editing {
                                isScrubbing = false
                                sink.seek(to: draftPosition)
                            }
                        }
                    )
                    .tint(SinkTheme.tealBright)
                    .disabled(track == nil)

                    HStack {
                        Text(formatTime(displayedPos))
                        Spacer()
                        Text(formatTime(track?.durationSec ?? 0))
                    }
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 24)

                // Transport controls (sticky shuffle, prev, play/pause, next, repeat)
                HStack(spacing: 26) {
                    Button {
                        sink.toggleShuffle()
                    } label: {
                        Image(systemName: "shuffle")
                            .font(.title3)
                            .foregroundStyle(sink.player.shuffle ? SinkTheme.tealBright : .secondary)
                    }
                    .accessibilityLabel("Перемешивание")

                    Button {
                        sink.prevTrack()
                    } label: {
                        Image(systemName: "backward.end.fill")
                            .font(.title2)
                    }
                    .disabled(track == nil)
                    .accessibilityLabel("Предыдущий трек")

                    Button {
                        if track != nil {
                            sink.togglePlay()
                        } else if let firstPlaylist = sink.library.playlists.first,
                                  let firstTrack = sink.library.tracks(for: firstPlaylist).first(where: { $0.isPlayable }) {
                            sink.playTrack(firstTrack, in: firstPlaylist)
                        }
                    } label: {
                        Image(systemName: sink.player.isPlaying ? "pause.fill" : "play.fill")
                            .font(.title.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 68, height: 68)
                            .background(SinkTheme.tealGradient, in: Circle())
                            .shadow(color: SinkTheme.tealBright.opacity(0.35), radius: 12, y: 6)
                    }
                    .accessibilityLabel(sink.player.isPlaying ? "Пауза" : "Играть")

                    Button {
                        sink.nextTrack()
                    } label: {
                        Image(systemName: "forward.end.fill")
                            .font(.title2)
                    }
                    .disabled(track == nil)
                    .accessibilityLabel("Следующий трек")

                    Button {
                        sink.toggleRepeat()
                    } label: {
                        Image(systemName: "repeat")
                            .font(.title3)
                            .foregroundStyle(sink.player.repeatEnabled ? SinkTheme.tealBright : .secondary)
                    }
                    .accessibilityLabel("Повтор")
                }
                .foregroundStyle(.primary)

                // Queue & Video Dock controls
                HStack(spacing: 12) {
                    Button {
                        sink.selectedTab = .library
                    } label: {
                        Label("Очередь · \(sink.player.queue.count)", systemImage: "list.bullet")
                            .font(.subheadline.weight(.medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }

                    Button {
                        sink.toggleVideoDock()
                        sink.selectedTab = .webApp
                    } label: {
                        Label(sink.player.videoOpen ? "Скрыть видео" : "Видео YouTube", systemImage: "play.rectangle")
                            .font(.subheadline.weight(.medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .disabled(track == nil)
                }
                .foregroundStyle(.primary)
                .padding(.horizontal, 20)
            }
            .padding(.vertical, 16)
        }
    }

    private var backgroundStatusBanner: some View {
        Button(action: onOpenSettings) {
            HStack(spacing: 10) {
                Image(systemName: backgroundAudioEnabled ? "lock.shield.fill" : "exclamationmark.triangle.fill")
                    .foregroundStyle(backgroundAudioEnabled ? SinkTheme.tealBright : SinkTheme.warning)
                VStack(alignment: .leading, spacing: 1) {
                    Text(backgroundAudioEnabled ? "Фоновый звук активен" : "Фоновый звук отключён")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.primary)
                    Text(backgroundAudioEnabled
                         ? "Защита всех фреймов + экран блокировки (Now Playing)"
                         : "Включите в настройках, чтобы звук не гас при блокировке")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.horizontal, 20)
        }
        .buttonStyle(.plain)
    }

    private var artworkHero: some View {
        Group {
            if let urlStr = track?.artworkUrl, let url = URL(string: urlStr) {
                AsyncImage(url: url) { phase in
                    if let img = phase.image {
                        img.resizable().scaledToFill()
                    } else {
                        artworkPlaceholder
                    }
                }
            } else {
                artworkPlaceholder
            }
        }
        .frame(width: 210, height: 210)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .shadow(color: SinkTheme.ink.opacity(0.24), radius: 18, y: 10)
    }

    private var artworkPlaceholder: some View {
        ZStack {
            SinkTheme.brandGradient
            SinkWaveGlyph(size: 86, color: SinkTheme.tealSoft)
        }
    }

    private func formatTime(_ sec: Double) -> String {
        let total = max(0, Int(sec))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}
