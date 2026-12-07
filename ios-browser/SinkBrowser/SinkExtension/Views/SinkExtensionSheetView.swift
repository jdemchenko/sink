import SwiftUI

struct SinkExtensionSheetView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var sink: SinkExtensionController
    @ObservedObject var settings: BrowserSettings
    @Environment(\.dismiss) private var dismiss
    @State private var isInSheetBarHidden: Bool = false
    @State private var inSheetBarDragOffset: CGFloat = 0

    private func shortTitle(for tab: SinkExtensionController.ExtensionTab) -> String {
        switch tab {
        case .player: return "Плеер"
        case .library: return "Медиатека"
        case .importLink: return "Импорт"
        }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                // Custom pill tab bar (icons + crisp labels without segmented-control truncation)
                HStack(spacing: 6) {
                    ForEach(SinkExtensionController.ExtensionTab.allCases) { tab in
                        let isSelected = sink.selectedTab == tab
                        Button {
                            withAnimation(.spring(response: 0.24, dampingFraction: 0.88)) {
                                sink.selectedTab = tab
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: tab.icon)
                                    .font(.caption.weight(.semibold))
                                Text(shortTitle(for: tab))
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.85)
                                if tab == .player && sink.player.isPlaying && !isSelected {
                                    Circle()
                                        .fill(SinkTheme.tealBright)
                                        .frame(width: 6, height: 6)
                                }
                            }
                            .foregroundStyle(isSelected ? .white : .secondary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .padding(.horizontal, 6)
                            .background(
                                isSelected ? AnyShapeStyle(SinkTheme.brandGradient) : AnyShapeStyle(Color.clear),
                                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(4)
                .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                .padding(.horizontal, 14)
                .padding(.top, 6)
                .padding(.bottom, 10)

                Divider()

                Group {
                    switch sink.selectedTab {
                    case .player:
                        SinkPlayerTabView(
                            sink: sink,
                            backgroundAudioEnabled: coordinator.settings.backgroundAudioEnabled,
                            onOpenSettings: {
                                dismiss()
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                                    coordinator.isSettingsPresented = true
                                }
                            }
                        )
                    case .library:
                        SinkLibraryTabView(sink: sink)
                    case .importLink:
                        SinkImportTabView(
                            sink: sink,
                            currentTabMusicLink: coordinator.tabManager.currentTab.detectedMusicLink
                        )
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                // Compact in-sheet Now Playing bar while browsing Library or Import (hideable by button or swipe-down)
                if (sink.selectedTab == .library || sink.selectedTab == .importLink),
                   !isInSheetBarHidden,
                   let track = sink.currentTrack {
                    Divider()
                    inSheetNowPlayingBar(track: track)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.spring(response: 0.25, dampingFraction: 0.88), value: isInSheetBarHidden)
            .background(SinkTheme.surfaceGrouped)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    HStack(spacing: 8) {
                        SinkWaveGlyph(size: 21, color: SinkTheme.tealBright)
                        Text("Синк")
                            .font(.headline.weight(.bold))
                    }
                }

                ToolbarItem(placement: .topBarTrailing) {
                    HStack(spacing: 12) {
                        Menu {
                            Button {
                                settings.showFloatingSinkMiniPlayer.toggle()
                            } label: {
                                Label(
                                    settings.showFloatingSinkMiniPlayer ? "Скрыть мини-плеер в браузере" : "Показать мини-плеер в браузере",
                                    systemImage: settings.showFloatingSinkMiniPlayer ? "eye.slash" : "eye"
                                )
                            }
                            if isInSheetBarHidden && sink.hasActiveTrack {
                                Button {
                                    withAnimation(.spring(response: 0.25, dampingFraction: 0.88)) {
                                        isInSheetBarHidden = false
                                    }
                                } label: {
                                    Label("Показать нижнюю панель плеера", systemImage: "rectangle.bottomthird.inset.filled")
                                }
                            }
                            Button {
                                sink.reloadSinkWebView()
                            } label: {
                                Label("Перезапустить плеер Синка", systemImage: "arrow.clockwise")
                            }
                            Button {
                                sink.loadDemoPlaylist()
                            } label: {
                                Label("Загрузить демо-плейлист", systemImage: "sparkles")
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }

                        Button("Готово") {
                            dismiss()
                        }
                        .fontWeight(.semibold)
                    }
                }
            }
        }
    }

    private func inSheetNowPlayingBar(track: SinkTrack) -> some View {
        HStack(spacing: 10) {
            Button {
                withAnimation(.spring(response: 0.24, dampingFraction: 0.88)) {
                    sink.selectedTab = .player
                }
            } label: {
                HStack(spacing: 10) {
                    Group {
                        if let artURL = track.effectiveArtworkURL {
                            AsyncImage(url: artURL) { phase in
                                if let img = phase.image {
                                    img.resizable().scaledToFill()
                                } else {
                                    SinkTheme.surfaceElevated
                                }
                            }
                        } else {
                            ZStack {
                                SinkTheme.brandGradient
                                SinkWaveGlyph(size: 16, color: SinkTheme.tealSoft)
                            }
                        }
                    }
                    .frame(width: 36, height: 36)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

                    VStack(alignment: .leading, spacing: 1) {
                        Text(track.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        Text(track.artist)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            HStack(spacing: 4) {
                Button {
                    sink.togglePlay()
                } label: {
                    Image(systemName: sink.player.isPlaying ? "pause.fill" : "play.fill")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(SinkTheme.tealGradient, in: Circle())
                }
                .accessibilityLabel(sink.player.isPlaying ? "Пауза" : "Играть")

                Button {
                    sink.nextTrack()
                } label: {
                    Image(systemName: "forward.end.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .frame(width: 34, height: 34)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Следующий трек")

                Button {
                    withAnimation(.spring(response: 0.25, dampingFraction: 0.88)) {
                        isInSheetBarHidden = true
                    }
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.secondary)
                        .frame(width: 26, height: 26)
                        .background(Color.primary.opacity(0.08), in: Circle())
                        .frame(width: 34, height: 34)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Скрыть нижний плеер")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(.bar)
        .offset(y: inSheetBarDragOffset)
        .opacity(Double(max(0.35, 1.0 - (inSheetBarDragOffset / 90.0))))
        .simultaneousGesture(
            DragGesture(minimumDistance: 10)
                .onChanged { value in
                    guard value.translation.height > 0,
                          abs(value.translation.height) > abs(value.translation.width) * 1.1
                    else { return }
                    inSheetBarDragOffset = min(80, value.translation.height)
                }
                .onEnded { value in
                    guard inSheetBarDragOffset > 0 else { return }
                    if value.translation.height > 24 || value.predictedEndTranslation.height > 48 {
                        inSheetBarDragOffset = 0
                        withAnimation(.spring(response: 0.25, dampingFraction: 0.88)) {
                            isInSheetBarHidden = true
                        }
                    } else {
                        withAnimation(.spring(response: 0.22, dampingFraction: 0.86)) {
                            inSheetBarDragOffset = 0
                        }
                    }
                }
        )
        .contextMenu {
            Button {
                withAnimation(.spring(response: 0.25, dampingFraction: 0.88)) {
                    isInSheetBarHidden = true
                }
            } label: {
                Label("Скрыть нижний плеер", systemImage: "chevron.down.circle")
            }
            Button(role: .destructive) {
                sink.stopAndClearActiveTrack()
            } label: {
                Label("Закрыть и остановить", systemImage: "stop.circle")
            }
        }
    }
}
