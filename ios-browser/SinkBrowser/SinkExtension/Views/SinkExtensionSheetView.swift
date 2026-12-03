import SwiftUI

struct SinkExtensionSheetView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var sink: SinkExtensionController
    @ObservedObject var settings: BrowserSettings
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("Раздел Синка", selection: $sink.selectedTab) {
                    ForEach(SinkExtensionController.ExtensionTab.allCases) { tab in
                        Label(tab.rawValue, systemImage: tab.icon)
                            .tag(tab)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 12)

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
                    case .webApp:
                        SinkWebEmbedView(sink: sink)
                            .onAppear { sink.isWebEmbedVisible = true }
                            .onDisappear { sink.isWebEmbedVisible = false }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .onDisappear {
                sink.isWebEmbedVisible = false
            }
            .background(SinkTheme.surfaceGrouped)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    HStack(spacing: 7) {
                        SinkWaveGlyph(size: 20, color: SinkTheme.tealBright)
                        Text("Синк")
                            .font(.headline.weight(.bold))
                        Text("Расширение")
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(SinkTheme.tealBright.opacity(0.16), in: Capsule())
                            .foregroundStyle(SinkTheme.teal)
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
                            Button {
                                coordinator.openSinkInBrowserTab()
                            } label: {
                                Label("Открыть Синк в отдельной вкладке", systemImage: "arrow.up.right.square")
                            }
                            Button {
                                sink.reloadSinkWebView()
                            } label: {
                                Label("Обновить Синк", systemImage: "arrow.clockwise")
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
}
