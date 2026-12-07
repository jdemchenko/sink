import SwiftUI
import UIKit

struct SinkMiniPlayerBar: View {
    @ObservedObject var sink: SinkExtensionController
    let backgroundAudioEnabled: Bool
    let onTapExpand: () -> Void
    let onHide: () -> Void
    let onCloseAndStop: () -> Void

    @State private var dragOffset: CGFloat = 0

    private func progressFraction(for track: SinkTrack) -> Double {
        guard track.durationSec > 0 else { return 0 }
        return min(1, max(0, sink.player.positionSec / track.durationSec))
    }

    private func triggerHaptic(_ style: UIImpactFeedbackGenerator.FeedbackStyle = .light) {
        let gen = UIImpactFeedbackGenerator(style: style)
        gen.impactOccurred()
    }

    private var verticalOpacity: Double {
        guard dragOffset > 0 else { return 1.0 }
        return Double(max(0.35, 1.0 - (dragOffset / 110.0)))
    }

    var body: some View {
        if let track = sink.currentTrack {
            VStack(spacing: 0) {
                // Subtle grab handle making swipe-up-to-expand and swipe-down-to-hide discoverable
                Capsule()
                    .fill(Color.white.opacity(0.30))
                    .frame(width: 34, height: 3.5)
                    .padding(.top, 5)
                    .padding(.bottom, 1)

                HStack(spacing: 10) {
                    Button {
                        guard abs(dragOffset) < 6 else { return }
                        onTapExpand()
                    } label: {
                        HStack(spacing: 10) {
                            artworkThumb(url: track.effectiveArtworkURL)

                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 5) {
                                    Text(track.title)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(.white)
                                        .lineLimit(1)

                                    if backgroundAudioEnabled && sink.player.isPlaying {
                                        Image(systemName: "waveform")
                                            .font(.caption2.weight(.bold))
                                            .foregroundStyle(SinkTheme.tealSoft)
                                    }
                                }

                                Text(track.artist)
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.72))
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    HStack(spacing: 4) {
                        Button {
                            triggerHaptic(.light)
                            sink.prevTrack()
                        } label: {
                            Image(systemName: "backward.end.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.white.opacity(0.9))
                                .frame(width: 32, height: 36)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Предыдущий трек")

                        Button {
                            triggerHaptic(.medium)
                            sink.togglePlay()
                        } label: {
                            Image(systemName: sink.player.isPlaying ? "pause.fill" : "play.fill")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(.white)
                                .frame(width: 36, height: 36)
                                .background(SinkTheme.tealBright.opacity(0.28), in: Circle())
                        }
                        .accessibilityLabel(sink.player.isPlaying ? "Пауза" : "Играть")

                        Button {
                            triggerHaptic(.light)
                            sink.nextTrack()
                        } label: {
                            Image(systemName: "forward.end.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.white.opacity(0.9))
                                .frame(width: 32, height: 36)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Следующий трек")

                        Button {
                            triggerHaptic(.light)
                            onHide()
                        } label: {
                            Image(systemName: "xmark")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(.white.opacity(0.92))
                                .frame(width: 28, height: 28)
                                .background(Color.white.opacity(0.15), in: Circle())
                                .frame(width: 36, height: 36)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Скрыть мини-плеер")
                    }
                }
                .padding(.leading, 12)
                .padding(.trailing, 6)
                .padding(.top, 4)
                .padding(.bottom, 8)

                // Thin progress bar along bottom edge
                GeometryReader { geo in
                    let pct = progressFraction(for: track)
                    ZStack(alignment: .leading) {
                        Rectangle().fill(Color.white.opacity(0.10))
                        Rectangle()
                            .fill(SinkTheme.tealBright)
                            .frame(width: geo.size.width * pct)
                    }
                }
                .frame(height: 2.5)
            }
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .background(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(SinkTheme.ink)
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(SinkTheme.tealBright.opacity(0.32), lineWidth: 1)
                    )
                    .shadow(color: .black.opacity(0.22), radius: 10, y: 4)
            )
            .padding(.horizontal, 10)
            .padding(.bottom, 4)
            .offset(y: dragOffset)
            .opacity(verticalOpacity)
            .simultaneousGesture(
                DragGesture(minimumDistance: 12)
                    .onChanged { value in
                        let dy = value.translation.height
                        let dx = value.translation.width
                        guard abs(dy) > abs(dx) * 1.1 else { return }
                        if dy > 0 {
                            dragOffset = min(96, dy)
                        } else {
                            // Elastic lift upward when swiping up to expand into the full player
                            dragOffset = max(-54, dy * 0.55)
                        }
                    }
                    .onEnded { value in
                        let dy = value.translation.height
                        let dx = value.translation.width
                        let predictedDy = value.predictedEndTranslation.height
                        let isVertical = abs(dy) > abs(dx) * 1.05 || abs(dragOffset) > 0
                        guard isVertical else {
                            if dragOffset != 0 {
                                withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                    dragOffset = 0
                                }
                            }
                            return
                        }

                        let shouldExpand = dy < -24 || predictedDy < -48
                        let shouldHide = dy > 26 || predictedDy > 52

                        if shouldExpand {
                            triggerHaptic(.light)
                            dragOffset = 0
                            onTapExpand()
                        } else if shouldHide {
                            triggerHaptic(.light)
                            dragOffset = 0
                            onHide()
                        } else {
                            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                dragOffset = 0
                            }
                        }
                    }
            )
            .contextMenu {
                Button(action: onTapExpand) {
                    Label("Открыть плеер", systemImage: "music.note")
                }
                Button(action: onHide) {
                    Label("Скрыть мини-плеер", systemImage: "chevron.down.circle")
                }
                Button(role: .destructive, action: onCloseAndStop) {
                    Label("Закрыть и остановить", systemImage: "stop.circle")
                }
            }
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    @ViewBuilder
    private func artworkThumb(url: URL?) -> some View {
        if let url {
            AsyncImage(url: url) { phase in
                if let image = phase.image {
                    image.resizable().scaledToFill()
                } else {
                    placeholderThumb
                }
            }
            .frame(width: 38, height: 38)
            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        } else {
            placeholderThumb
        }
    }

    private var placeholderThumb: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(SinkTheme.inkSoft)
            SinkWaveGlyph(size: 20, color: SinkTheme.tealSoft)
        }
        .frame(width: 38, height: 38)
    }
}
