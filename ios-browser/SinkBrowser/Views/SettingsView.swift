import SwiftUI

struct SettingsView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var settings: BrowserSettings
    @Environment(\.dismiss) private var dismiss

    @State private var showClearConfirm = false

    var body: some View {
        NavigationStack {
            Form {
                // MARK: - Brave-class Background Audio
                Section {
                    Toggle("Включить фоновый звук", isOn: $settings.backgroundAudioEnabled)
                        .tint(SinkTheme.tealBright)

                    if settings.backgroundAudioEnabled {
                        Toggle("Защита всех фреймов (visibilityState)", isOn: $settings.spoofVisibilityAllFrames)
                            .tint(SinkTheme.tealBright)
                        Toggle("Защита от автопаузы WebKit", isOn: $settings.preventWebKitAutoPause)
                            .tint(SinkTheme.tealBright)
                        Toggle("Защита Picture-in-Picture", isOn: $settings.protectPictureInPicture)
                            .tint(SinkTheme.tealBright)
                        Toggle("Экран блокировки (Now Playing)", isOn: $settings.lockScreenNowPlayingEnabled)
                            .tint(SinkTheme.tealBright)
                        Toggle("Повторный запуск в фоне (250 мс)", isOn: $settings.backgroundResumeGuard250ms)
                            .tint(SinkTheme.tealBright)
                    }
                } header: {
                    Text("Фоновое воспроизведение (Brave-движок)")
                } footer: {
                    Text("Инжектирует WKUserScript во все фреймы (включая YouTube IFrame), удерживает AVAudioSession (.playback) и связывает управление с экраном блокировки iPhone.")
                }

                // MARK: - Sink Extension
                Section {
                    Toggle("Встроенный локальный сервер Синка", isOn: $settings.useEmbeddedSinkServer)
                        .tint(SinkTheme.tealBright)
                        .onChange(of: settings.useEmbeddedSinkServer) { _ in
                            coordinator.sinkExtension.reloadSinkWebView()
                        }

                    if settings.useEmbeddedSinkServer {
                        HStack {
                            Text("Локальный адрес")
                            Spacer()
                            Text("127.0.0.1:\(coordinator.embeddedServer.port)")
                                .font(.footnote.monospaced())
                                .foregroundStyle(.secondary)
                        }
                    } else {
                        HStack {
                            Text("Внешний сервер")
                            Spacer()
                            TextField("https://your-sink-host", text: $settings.sinkBaseURLString)
                                .multilineTextAlignment(.trailing)
                                .foregroundStyle(.secondary)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                        }
                    }
                    Toggle("Кнопка «+ В Синк» в адресной строке", isOn: $settings.detectMusicLinksInOmnibar)
                        .tint(SinkTheme.tealBright)
                    Toggle("Мини-плеер Синка поверх вкладок", isOn: $settings.showFloatingSinkMiniPlayer)
                        .tint(SinkTheme.tealBright)
                } header: {
                    Text("Встроенное расширение Синк")
                } footer: {
                    Text("Веб-приложение, API импорта, поиск текстов (LRCLIB) и SQLite-база работают прямо внутри iOS-приложения без облачного сервера.")
                }

                // MARK: - Privacy & Security
                Section {
                    Toggle("Блокировка рекламы и трекеров", isOn: $settings.trackerBlockingEnabled)
                        .tint(SinkTheme.tealBright)
                    Toggle("Блокировать всплывающие окна", isOn: $settings.blockPopups)
                        .tint(SinkTheme.tealBright)
                    Toggle("HTTPS-First (автопереход на HTTPS)", isOn: $settings.httpsFirstEnabled)
                        .tint(SinkTheme.tealBright)

                    if settings.blockedTrackersCount > 0 {
                        HStack {
                            Text("Заблокировано рекламы и трекеров")
                            Spacer()
                            Text("\(settings.blockedTrackersCount)")
                                .font(.footnote.monospacedDigit().weight(.semibold))
                                .foregroundStyle(SinkTheme.tealBright)
                        }
                    }

                    Button(role: .destructive) {
                        showClearConfirm = true
                    } label: {
                        Label("Очистить кэш, cookies и историю", systemImage: "trash")
                    }
                } header: {
                    Text("Приватность и блокировщик рекламы")
                } footer: {
                    Text("Нативный WKContentRuleList + косметический фильтр режут рекламные сети (Google, РСЯ/AdFox, myTarget, pop-under), трекеры и рекламу на YouTube во вкладках браузера.")
                }

                // MARK: - Search & Browsing
                Section("Поиск и отображение") {
                    Picker("Поисковая система", selection: $settings.searchEngine) {
                        ForEach(SearchEngine.allCases) { engine in
                            Text(engine.displayName).tag(engine)
                        }
                    }

                    Toggle("Открывать сайты как на ПК по умолчанию", isOn: $settings.defaultDesktopMode)
                        .tint(SinkTheme.tealBright)
                }

                // MARK: - About & Honest ToS Note
                Section {
                    HStack {
                        Text("Версия")
                        Spacer()
                        Text("1.0.0 (Синк Браузер)")
                            .foregroundStyle(.secondary)
                    }

                    Button("Показать приветственный экран") {
                        dismiss()
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                            settings.hasCompletedOnboarding = false
                        }
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Label("Про App Store и правила YouTube", systemImage: "info.circle")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(SinkTheme.teal)
                        Text("Фоновый обход паузы на YouTube предназначен для личной установки через Xcode или TestFlight. При публичной подаче в App Store как музыкального плеера YouTube возможен отказ по правилам YouTube API ToS и App Review 5.2.3.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                } header: {
                    Text("О приложении")
                }
            }
            .navigationTitle("Настройки")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                        .fontWeight(.semibold)
                }
            }
            .confirmationDialog(
                "Удалить данные сайтов и историю посещений?",
                isPresented: $showClearConfirm,
                titleVisibility: .visible
            ) {
                Button("Очистить всё", role: .destructive) {
                    coordinator.clearWebsiteData()
                    coordinator.historyStore.clearAll()
                }
                Button("Отмена", role: .cancel) {}
            }
        }
    }
}
