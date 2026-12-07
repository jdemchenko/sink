import AppKit
import SwiftUI
import WebKit

struct SinkPlayerTabView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var sink: SinkExtensionController

    @State private var isDraggingScrubber = false
    @State private var draggedSeconds: Double = 0
    @State private var isQueuePresented = false
    @State private var isLyricsPresented = false
    @State private var lyricsText: String?
    @State private var lyricsSource: String = ""
    @State private var isLoadingLyrics = false

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                if let track = sink.currentTrack {
                    artworkHero(track: track)
                    trackMetadata(track: track)
                    if let error = sink.player.embedError, !error.isEmpty {
                        embedErrorCard(message: error, track: track)
                    }
                    scrubber(track: track)
                    transportControls
                    secondaryActions(track: track)
                    accountStatusCard
                } else {
                    emptyPlayerState
                }
            }
            .padding(18)
        }
        .sheet(isPresented: $isQueuePresented) {
            queueSheet
        }
        .sheet(isPresented: $isLyricsPresented) {
            lyricsSheet
        }
    }

    private func artworkHero(track: SinkTrack) -> some View {
        ZStack(alignment: .bottomTrailing) {
            SinkCoverThumbnail(url: track.effectiveArtworkURL, size: 196, cornerRadius: 16)
                .shadow(color: .black.opacity(0.18), radius: 14, y: 6)

            if sink.isPlayingViaYouTubeAccount {
                Label("YouTube 18+", systemImage: "person.crop.circle.badge.checkmark")
                    .font(.system(size: 10, weight: .semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(8)
            }
        }
    }

    private func trackMetadata(track: SinkTrack) -> some View {
        VStack(spacing: 4) {
            Text(track.title)
                .font(.system(size: 16, weight: .bold))
                .multilineTextAlignment(.center)
                .lineLimit(2)

            Text(track.artist)
                .font(.system(size: 13))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .lineLimit(1)

            HStack(spacing: 6) {
                if coordinator.settings.backgroundAudioEnabled {
                    Label("Фоновый звук активен", systemImage: "waveform")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(SinkTheme.teal)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(SinkTheme.tealSoft, in: Capsule())
                }
                if let ytId = track.youtubeId, !ytId.isEmpty {
                    Text("YouTube")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                }
            }
            .padding(.top, 2)
        }
    }

    private func embedErrorCard(message: String, track: SinkTrack) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(SinkTheme.warning)
                Text(message)
                    .font(.system(size: 12))
                    .foregroundStyle(.primary)
            }
            HStack(spacing: 8) {
                if !sink.isYouTubeSignedIn {
                    Button("Войти в YouTube (18+)") {
                        sink.isYouTubeSignInPresented = true
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(SinkTheme.teal)
                    .controlSize(.small)
                } else if let ytId = track.youtubeId, !ytId.isEmpty {
                    Button("Открыть через аккаунт YouTube") {
                        sink.startSignedInYouTubePlayback(trackId: track.id, videoId: ytId)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(SinkTheme.teal)
                    .controlSize(.small)
                }
                Button("Повторить") {
                    sink.retryCurrentTrack()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SinkTheme.warning.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
    }

    private func scrubber(track: SinkTrack) -> some View {
        let total = max(track.durationSec, 1)
        let current = isDraggingScrubber ? draggedSeconds : min(sink.player.positionSec, total)

        return VStack(spacing: 4) {
            Slider(
                value: Binding(
                    get: { current },
                    set: { newValue in
                        isDraggingScrubber = true
                        draggedSeconds = newValue
                    }
                ),
                in: 0...total,
                onEditingChanged: { editing in
                    if !editing {
                        isDraggingScrubber = false
                        sink.seek(to: draggedSeconds)
                    }
                }
            )
            .tint(SinkTheme.teal)

            HStack {
                Text(formatDuration(current))
                Spacer()
                Text(formatDuration(track.durationSec))
            }
            .font(.system(size: 11, design: .monospaced))
            .foregroundStyle(.secondary)
        }
    }

    private var transportControls: some View {
        HStack(spacing: 18) {
            Button {
                sink.toggleShuffle()
            } label: {
                Image(systemName: "shuffle")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(sink.player.shuffle ? SinkTheme.teal : .secondary)
            }
            .buttonStyle(.borderless)
            .help("Перемешать")

            Button {
                sink.prevTrack()
            } label: {
                Image(systemName: "backward.fill")
                    .font(.system(size: 20))
            }
            .buttonStyle(.borderless)
            .help("Предыдущий трек (⌥⌘←)")

            Button {
                sink.togglePlay()
            } label: {
                ZStack {
                    Circle()
                        .fill(SinkTheme.teal)
                        .frame(width: 48, height: 48)
                    Image(systemName: sink.player.isPlaying ? "pause.fill" : "play.fill")
                        .font(.system(size: 19, weight: .bold))
                        .foregroundStyle(.white)
                        .offset(x: sink.player.isPlaying ? 0 : 1.5)
                }
            }
            .buttonStyle(.plain)
            .help("Воспроизведение / Пауза (⌥⌘Space)")

            Button {
                sink.nextTrack()
            } label: {
                Image(systemName: "forward.fill")
                    .font(.system(size: 20))
            }
            .buttonStyle(.borderless)
            .help("Следующий трек (⌥⌘→)")

            Button {
                sink.toggleRepeat()
            } label: {
                Image(systemName: "repeat")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(sink.player.repeatEnabled ? SinkTheme.teal : .secondary)
            }
            .buttonStyle(.borderless)
            .help("Повтор")
        }
    }

    private func secondaryActions(track: SinkTrack) -> some View {
        HStack(spacing: 10) {
            Button {
                isQueuePresented = true
            } label: {
                Label("Очередь (\(sink.queuedTracks.count))", systemImage: "list.bullet")
                    .font(.system(size: 12, weight: .medium))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)

            Button {
                loadLyrics()
                isLyricsPresented = true
            } label: {
                Label("Текст", systemImage: "text.quote")
                    .font(.system(size: 12, weight: .medium))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)

            if let ytId = track.youtubeId, !ytId.isEmpty,
               let url = URL(string: "https://www.youtube.com/watch?v=\(ytId)") {
                Button {
                    coordinator.tabManager.createTab(url: url, isPrivate: false, select: true)
                } label: {
                    Image(systemName: "play.rectangle")
                        .font(.system(size: 12))
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .help("Открыть видео YouTube во вкладке")
            }
        }
    }

    private var accountStatusCard: some View {
        HStack(spacing: 10) {
            Image(systemName: sink.isYouTubeSignedIn ? "checkmark.seal.fill" : "person.crop.circle")
                .foregroundStyle(sink.isYouTubeSignedIn ? SinkTheme.success : .secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(sink.isYouTubeSignedIn ? "YouTube подключён (18+)" : "Аккаунт YouTube (для 18+)")
                    .font(.system(size: 12, weight: .semibold))
                Text(sink.isYouTubeSignedIn
                     ? "Треки с возрастным ограничением играют внутри приложения"
                     : "Войдите, чтобы слушать треки 18+ без выхода из плеера")
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if sink.isYouTubeSignedIn {
                Button("Выйти") {
                    sink.signOutOfYouTube()
                }
                .buttonStyle(.bordered)
                .controlSize(.mini)
            } else {
                Button("Войти") {
                    sink.isYouTubeSignInPresented = true
                }
                .buttonStyle(.bordered)
                .controlSize(.mini)
            }
        }
        .padding(10)
        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(SinkTheme.borderSubtle, lineWidth: 1)
        )
    }

    private var emptyPlayerState: some View {
        VStack(spacing: 14) {
            SinkWaveGlyph(size: 56)
            Text("Очередь пуста")
                .font(.system(size: 16, weight: .bold))
            Text("Выберите трек из медиатеки или импортируйте плейлист из Spotify, Яндекс Музыки или YouTube.")
                .font(.system(size: 12.5))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)

            HStack(spacing: 10) {
                Button("Медиатека") {
                    sink.selectedTab = .library
                }
                .buttonStyle(.bordered)

                Button("Импортировать") {
                    sink.selectedTab = .importLink
                }
                .buttonStyle(.borderedProminent)
                .tint(SinkTheme.teal)
            }
        }
        .padding(.vertical, 36)
    }

    private var queueSheet: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Очередь воспроизведения")
                    .font(.headline)
                Spacer()
                Button("Готово") { isQueuePresented = false }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(14)
            Divider()

            if sink.queuedTracks.isEmpty {
                ContentUnavailableView("Очередь пуста", systemImage: "music.note.list")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List {
                    ForEach(sink.queuedTracks) { track in
                        let isCurrent = track.id == sink.player.currentTrackId
                        Button {
                            sink.playTrackFromQueue(track)
                            isQueuePresented = false
                        } label: {
                            HStack(spacing: 10) {
                                SinkCoverThumbnail(url: track.effectiveArtworkURL, size: 36, cornerRadius: 6)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(track.title)
                                        .font(.system(size: 13, weight: isCurrent ? .bold : .medium))
                                        .foregroundStyle(isCurrent ? SinkTheme.teal : .primary)
                                        .lineLimit(1)
                                    Text(track.artist)
                                        .font(.system(size: 11))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Spacer()
                                if isCurrent {
                                    Image(systemName: "waveform")
                                        .foregroundStyle(SinkTheme.teal)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .listStyle(.inset)
            }
        }
        .frame(width: 420, height: 480)
    }

    private var lyricsSheet: some View {
        VStack(spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(sink.currentTrack?.title ?? "Текст песни")
                        .font(.headline)
                    if !lyricsSource.isEmpty {
                        Text("Источник: \(lyricsSource)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Button("Закрыть") { isLyricsPresented = false }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(14)
            Divider()

            if isLoadingLyrics {
                VStack(spacing: 10) {
                    ProgressView()
                    Text("Поиск текста в локальном кэше и LRCLIB…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let text = lyricsText, !text.isEmpty {
                ScrollView {
                    Text(text)
                        .font(.system(size: 14))
                        .lineSpacing(6)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                }
            } else {
                ContentUnavailableView(
                    "Текст не найден",
                    systemImage: "text.quote",
                    description: Text("Для этого трека не удалось найти текст в LRCLIB.")
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(width: 460, height: 520)
    }

    private func loadLyrics() {
        guard let track = sink.currentTrack else { return }
        isLoadingLyrics = true
        lyricsText = nil
        lyricsSource = ""
        Task {
            let result = await SinkLyricsService.lookup(
                trackId: track.id,
                title: track.title,
                artist: track.artist,
                durationSec: track.durationSec > 0 ? Int(track.durationSec.rounded()) : nil
            )
            lyricsText = result.lyrics
            lyricsSource = result.source
            isLoadingLyrics = false
        }
    }

    private func formatDuration(_ seconds: Double) -> String {
        guard seconds.isFinite && seconds >= 0 else { return "0:00" }
        let total = Int(seconds)
        let m = total / 60
        let s = total % 60
        return String(format: "%d:%02d", m, s)
    }
}

/// Native macOS sheet hosting a first-party YouTube/Google sign-in WKWebView backed by
/// `WKWebsiteDataStore.default()` so 18+ tracks play seamlessly inside Sink.
struct YouTubeSignInSheetView: View {
    @ObservedObject var sink: SinkExtensionController
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Вход в YouTube")
                        .font(.headline)
                    Text("Cookies сохраняются только локально в этом браузере")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("Готово") {
                    sink.handleYouTubeSignInCompleted()
                    dismiss()
                }
                .buttonStyle(.borderedProminent)
                .tint(SinkTheme.teal)
            }
            .padding(14)
            Divider()
            YouTubeSignInWebView(onAuthChanged: {
                sink.refreshYouTubeAuthStatus()
            })
        }
        .frame(width: 540, height: 640)
    }
}

private struct YouTubeSignInWebView: NSViewRepresentable {
    let onAuthChanged: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onAuthChanged: onAuthChanged)
    }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "Version/18.0 Safari/605.1.15"
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        if let url = URL(string: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/") {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let onAuthChanged: () -> Void
        init(onAuthChanged: @escaping () -> Void) {
            self.onAuthChanged = onAuthChanged
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            onAuthChanged()
        }
    }
}
