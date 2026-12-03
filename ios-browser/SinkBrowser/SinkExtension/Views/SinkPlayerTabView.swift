import SwiftUI
import UIKit

struct SinkPlayerTabView: View {
    @ObservedObject var sink: SinkExtensionController
    let backgroundAudioEnabled: Bool
    let onOpenSettings: () -> Void

    @State private var isScrubbing = false
    @State private var draftPosition: Double = 0
    @State private var isQueueSheetPresented = false

    private var track: SinkTrack? { sink.currentTrack }
    private var knownDuration: Double { max(0, track?.durationSec ?? 0) }
    private var sliderDuration: Double { max(1, knownDuration, sink.player.positionSec) }
    private var displayedPos: Double { isScrubbing ? draftPosition : sink.player.positionSec }
    private var canSeek: Bool { track != nil && knownDuration > 0 }

    private func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle = .light) {
        let gen = UIImpactFeedbackGenerator(style: style)
        gen.impactOccurred()
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                if !backgroundAudioEnabled {
                    backgroundWarningBanner
                }

                if let embedError = sink.player.embedError, !embedError.isEmpty {
                    embedErrorBanner(embedError)
                }

                artworkHero
                    .padding(.top, backgroundAudioEnabled ? 8 : 0)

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
                            get: { min(max(0, displayedPos), sliderDuration) },
                            set: { val in
                                isScrubbing = true
                                draftPosition = val
                            }
                        ),
                        in: 0...sliderDuration,
                        onEditingChanged: { editing in
                            if editing {
                                isScrubbing = true
                                draftPosition = sink.player.positionSec
                            } else {
                                isScrubbing = false
                                sink.seek(to: draftPosition)
                            }
                        }
                    )
                    .tint(SinkTheme.tealBright)
                    .disabled(!canSeek)

                    HStack {
                        Text(formatTime(displayedPos))
                        Spacer()
                        Text(knownDuration > 0 ? formatTime(knownDuration) : "--:--")
                    }
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 24)

                // Transport controls (sticky shuffle, prev, play/pause, next, repeat)
                HStack(spacing: 22) {
                    Button {
                        impact(.light)
                        sink.toggleShuffle()
                    } label: {
                        Image(systemName: "shuffle")
                            .font(.title3)
                            .foregroundStyle(sink.player.shuffle ? SinkTheme.tealBright : .secondary)
                            .frame(width: 40, height: 40)
                            .background(
                                sink.player.shuffle ? SinkTheme.tealBright.opacity(0.16) : Color.clear,
                                in: Circle()
                            )
                    }
                    .accessibilityLabel("Перемешивание")

                    Button {
                        impact(.light)
                        sink.prevTrack()
                    } label: {
                        Image(systemName: "backward.end.fill")
                            .font(.title2)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .disabled(track == nil)
                    .accessibilityLabel("Предыдущий трек")

                    Button {
                        impact(.medium)
                        sink.togglePlay()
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
                        impact(.light)
                        sink.nextTrack()
                    } label: {
                        Image(systemName: "forward.end.fill")
                            .font(.title2)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .disabled(track == nil)
                    .accessibilityLabel("Следующий трек")

                    Button {
                        impact(.light)
                        sink.toggleRepeat()
                    } label: {
                        Image(systemName: "repeat")
                            .font(.title3)
                            .foregroundStyle(sink.player.repeatEnabled ? SinkTheme.tealBright : .secondary)
                            .frame(width: 40, height: 40)
                            .background(
                                sink.player.repeatEnabled ? SinkTheme.tealBright.opacity(0.16) : Color.clear,
                                in: Circle()
                            )
                    }
                    .accessibilityLabel("Повтор")
                }
                .foregroundStyle(.primary)

                if !sink.isAppReady && sink.player.isPlaying {
                    HStack(spacing: 6) {
                        ProgressView()
                            .controlSize(.mini)
                        Text("Запуск плеера…")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                // Queue & Video Dock controls
                HStack(spacing: 12) {
                    Button {
                        if sink.queuedTracks.isEmpty {
                            sink.selectedTab = .library
                        } else {
                            isQueueSheetPresented = true
                        }
                    } label: {
                        Label("Очередь · \(sink.queuedTracks.count)", systemImage: "list.bullet")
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

                if track == nil {
                    if sink.library.playlists.isEmpty {
                        HStack(spacing: 10) {
                            Button {
                                sink.selectedTab = .importLink
                            } label: {
                                Label("Импортировать", systemImage: "link.badge.plus")
                                    .font(.subheadline.weight(.semibold))
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(SinkTheme.teal)

                            Button {
                                sink.loadDemoPlaylist()
                            } label: {
                                Label("Пример", systemImage: "sparkles")
                                    .font(.subheadline.weight(.medium))
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                        }
                        .padding(.horizontal, 20)
                    } else {
                        Button {
                            sink.selectedTab = .library
                        } label: {
                            Label("Открыть медиатеку", systemImage: "music.note.list")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 4)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(SinkTheme.teal)
                        .padding(.horizontal, 20)
                    }
                }

                if backgroundAudioEnabled {
                    Button(action: onOpenSettings) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(SinkTheme.tealBright)
                                .frame(width: 6, height: 6)
                            Text("Фоновый звук активен · экран блокировки")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(SinkTheme.surfaceCard, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 4)
                }
            }
            .padding(.vertical, 16)
        }
        .onChange(of: sink.player.currentTrackId) { _ in
            isScrubbing = false
            draftPosition = 0
        }
        .sheet(isPresented: $isQueueSheetPresented) {
            queueSheetView
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    private func embedErrorBanner(_ message: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(SinkTheme.warning)
            Text(message)
                .font(.caption)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("Повтор") {
                sink.retryCurrentTrack()
            }
            .font(.caption.weight(.semibold))
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(SinkTheme.warning.opacity(0.14), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 20)
    }

    private var queueSheetView: some View {
        NavigationStack {
            List {
                Section(
                    sink.player.shuffle
                        ? "Очередь (перемешана · \(sink.queuedTracks.count))"
                        : "Очередь (\(sink.queuedTracks.count))"
                ) {
                    ForEach(sink.queuedTracks) { item in
                        let isCurrent = sink.player.currentTrackId == item.id
                        Button {
                            sink.playTrackFromQueue(item)
                            isQueueSheetPresented = false
                        } label: {
                            HStack(spacing: 12) {
                                queueRowArtwork(for: item, isCurrent: isCurrent)

                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.title)
                                        .font(.subheadline.weight(isCurrent ? .bold : .medium))
                                        .foregroundStyle(isCurrent ? SinkTheme.teal : .primary)
                                        .lineLimit(1)
                                    Text(item.artist)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }

                                Spacer()

                                Text(item.formattedDuration)
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .disabled(!item.isPlayable)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Очередь")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") {
                        isQueueSheetPresented = false
                    }
                }
            }
        }
    }

    private func queueRowArtwork(for item: SinkTrack, isCurrent: Bool) -> some View {
        ZStack {
            if let url = item.effectiveArtworkURL {
                AsyncImage(url: url) { phase in
                    if let img = phase.image {
                        img.resizable().scaledToFill()
                    } else {
                        SinkTheme.surfaceElevated
                    }
                }
            } else {
                SinkTheme.surfaceElevated
            }

            if isCurrent {
                Color.black.opacity(0.45)
                Image(systemName: sink.player.isPlaying ? "waveform" : "play.fill")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.white)
            }
        }
        .frame(width: 40, height: 40)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private var backgroundWarningBanner: some View {
        Button(action: onOpenSettings) {
            HStack(spacing: 10) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(SinkTheme.warning)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Фоновый звук отключён")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.primary)
                    Text("Включите в настройках, чтобы музыка играла при блокировке экрана")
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
            .background(SinkTheme.warning.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.horizontal, 20)
        }
        .buttonStyle(.plain)
    }

    private var artworkHero: some View {
        Group {
            if let url = track?.effectiveArtworkURL {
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
        .frame(width: 230, height: 230)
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
