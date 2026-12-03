import SwiftUI
import UIKit
import WebKit

struct SinkPlayerTabView: View {
    @ObservedObject var sink: SinkExtensionController
    let backgroundAudioEnabled: Bool
    let onOpenSettings: () -> Void

    @State private var isScrubbing = false
    @State private var draftPosition: Double = 0
    @State private var isQueueSheetPresented = false
    @State private var isLyricsSheetPresented = false
    @State private var lyricsText: String?
    @State private var lyricsLoading = false
    @State private var lyricsTrackId: String?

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

                // Queue & Native Lyrics controls (100% embedded, zero WebView tab dependency)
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
                        isLyricsSheetPresented = true
                        loadLyricsForCurrentTrack()
                    } label: {
                        Label("Слова", systemImage: "text.quote")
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

                // In-player YouTube account status & sign-in for 18+ / age-restricted tracks
                youtubeAccountPill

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
                    .padding(.top, 2)
                }
            }
            .padding(.vertical, 16)
        }
        .onAppear {
            sink.refreshYouTubeAuthStatus()
        }
        .onChange(of: sink.player.currentTrackId) { _ in
            isScrubbing = false
            draftPosition = 0
            if isLyricsSheetPresented {
                loadLyricsForCurrentTrack()
            }
        }
        .sheet(isPresented: $isQueueSheetPresented) {
            queueSheetView
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $isLyricsSheetPresented) {
            lyricsSheetView
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $sink.isYouTubeSignInPresented) {
            SinkYouTubeSignInSheet(
                onSignedIn: {
                    sink.handleYouTubeSignInCompleted()
                },
                onClose: {
                    sink.isYouTubeSignInPresented = false
                    sink.refreshYouTubeAuthStatus()
                }
            )
        }
    }

    private func loadLyricsForCurrentTrack() {
        guard let current = track else {
            lyricsText = nil
            lyricsTrackId = nil
            lyricsLoading = false
            return
        }
        if lyricsTrackId == current.id && (lyricsLoading || lyricsText != nil) {
            return
        }
        lyricsTrackId = current.id
        lyricsText = nil
        lyricsLoading = true
        let trackId = current.id
        let title = current.title
        let artist = current.artist
        let duration = current.durationSec > 0 ? Int(current.durationSec.rounded()) : nil
        Task {
            let result = await SinkLyricsService.lookup(
                trackId: trackId,
                title: title,
                artist: artist,
                durationSec: duration
            )
            await MainActor.run {
                guard lyricsTrackId == trackId else { return }
                lyricsText = result.lyrics
                lyricsLoading = false
            }
        }
    }

    private var lyricsSheetView: some View {
        NavigationStack {
            Group {
                if lyricsLoading {
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("Ищем текст песни…")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let text = lyricsText, !text.isEmpty {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            if let current = track {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(current.title)
                                        .font(.headline)
                                    Text(current.artist)
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                }
                                Divider()
                            }
                            Text(text)
                                .font(.body)
                                .lineSpacing(5)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(20)
                    }
                } else {
                    VStack(spacing: 10) {
                        Image(systemName: "text.quote")
                            .font(.largeTitle)
                            .foregroundStyle(.secondary)
                        Text("Текст песни не найден")
                            .font(.headline)
                        Text("Проверили локальный кэш и базу LRCLIB для этого трека.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 24)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationTitle("Слова")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") {
                        isLyricsSheetPresented = false
                    }
                }
            }
        }
    }

    private var youtubeAccountPill: some View {
        Group {
            if sink.isYouTubeSignedIn {
                Menu {
                    Button {
                        sink.openYouTubeSignIn()
                    } label: {
                        Label("Сменить аккаунт YouTube", systemImage: "person.crop.circle.badge.checkmark")
                    }
                    Button(role: .destructive) {
                        sink.signOutOfYouTube()
                    } label: {
                        Label("Выйти из YouTube", systemImage: "rectangle.portrait.and.arrow.right")
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "person.crop.circle.fill.badge.checkmark")
                            .font(.caption)
                            .foregroundStyle(SinkTheme.tealBright)
                        Text(
                            sink.isPlayingViaYouTubeAccount
                                ? "YouTube аккаунт активен · режим 18+"
                                : "YouTube аккаунт подключён · 18+ доступны"
                        )
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(SinkTheme.surfaceCard, in: Capsule())
                }
            } else {
                Button {
                    sink.openYouTubeSignIn()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "person.crop.circle.badge.plus")
                            .font(.caption)
                            .foregroundStyle(SinkTheme.tealBright)
                        Text("Войти в YouTube · для треков 18+")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.primary)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(SinkTheme.surfaceCard, in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.top, 2)
    }

    private func embedErrorBanner(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(SinkTheme.warning)
                Text(message)
                    .font(.caption)
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
            }
            HStack(spacing: 8) {
                if !sink.isYouTubeSignedIn {
                    Button {
                        sink.openYouTubeSignIn()
                    } label: {
                        Label("Войти в YouTube", systemImage: "person.crop.circle.badge.plus")
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.borderedProminent)
                    .tint(SinkTheme.teal)
                    .controlSize(.small)
                }
                Button("Повтор") {
                    sink.retryCurrentTrack()
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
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

/// Native in-player YouTube Sign-In sheet sharing `WKWebsiteDataStore.default()` so 18+ /
/// age-restricted tracks play inside Sink using the user's own signed-in YouTube account.
private struct SinkYouTubeSignInSheet: View {
    let onSignedIn: () -> Void
    let onClose: () -> Void

    @State private var isLoading = true

    var body: some View {
        NavigationStack {
            ZStack(alignment: .top) {
                SinkYouTubeSignInWebView(
                    isLoading: $isLoading,
                    onSignedIn: onSignedIn
                )

                if isLoading {
                    ProgressView()
                        .progressViewStyle(.linear)
                        .tint(SinkTheme.tealBright)
                }
            }
            .navigationTitle("Вход в YouTube")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Закрыть") {
                        onClose()
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") {
                        onSignedIn()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }
}

private struct SinkYouTubeSignInWebView: UIViewRepresentable {
    @Binding var isLoading: Bool
    let onSignedIn: () -> Void

    private static let signInURL = URL(
        string: "https://accounts.google.com/ServiceLogin?service=youtube&passive=true&continue=https%3A%2F%2Fm.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Dm%26next%3Dhttps%253A%252F%252Fm.youtube.com%252F"
    )!

    func makeCoordinator() -> Coordinator {
        Coordinator(isLoading: $isLoading, onSignedIn: onSignedIn)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "Version/18.0 Mobile/15E148 Safari/604.1"
        config.allowsInlineMediaPlayback = true

        let webView = WKWebView(frame: UIScreen.main.bounds, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.load(URLRequest(url: Self.signInURL))
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        @Binding var isLoading: Bool
        let onSignedIn: () -> Void
        private var didCompleteSignIn = false

        init(isLoading: Binding<Bool>, onSignedIn: @escaping () -> Void) {
            _isLoading = isLoading
            self.onSignedIn = onSignedIn
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            // Keep Google OAuth / 2FA / account-picker target="_blank" flows inside this sheet.
            if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
                webView.load(URLRequest(url: url))
            }
            return nil
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            DispatchQueue.main.async {
                self.isLoading = true
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            DispatchQueue.main.async {
                self.isLoading = false
            }
            checkSignedInCookiesIfOnYouTube(webView)
            // YouTube sometimes finalizes auth cookies slightly after initial m.youtube.com paint.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self, weak webView] in
                guard let self, let webView, !self.didCompleteSignIn else { return }
                self.checkSignedInCookiesIfOnYouTube(webView)
            }
        }

        private func checkSignedInCookiesIfOnYouTube(_ webView: WKWebView) {
            guard !didCompleteSignIn else { return }
            let host = webView.url?.host?.lowercased() ?? ""
            guard host == "m.youtube.com" || host == "www.youtube.com" || host == "youtube.com" else {
                return
            }
            let path = webView.url?.path.lowercased() ?? ""
            if path.contains("signin") { return }

            WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
                guard let self, !self.didCompleteSignIn else { return }
                if SinkExtensionController.hasSignedInYouTubeCookies(cookies) {
                    DispatchQueue.main.async {
                        guard !self.didCompleteSignIn else { return }
                        self.didCompleteSignIn = true
                        self.onSignedIn()
                    }
                }
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            DispatchQueue.main.async {
                self.isLoading = false
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            DispatchQueue.main.async {
                self.isLoading = false
            }
        }
    }
}
