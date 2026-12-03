import SwiftUI

struct SettingsView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var settings: BrowserSettings

    @State private var confirmClearData = false

    init(coordinator: AppCoordinator) {
        self.coordinator = coordinator
        self.settings = coordinator.settings
    }

    var body: some View {
        TabView {
            mediaTab
                .tabItem {
                    Label("Фоновое аудио", systemImage: "waveform")
                }

            sinkTab
                .tabItem {
                    Label("Синк", systemImage: "music.note.house")
                }

            privacyTab
                .tabItem {
                    Label("Приватность", systemImage: "lock.shield")
                }

            aboutTab
                .tabItem {
                    Label("О браузере", systemImage: "info.circle")
                }
        }
        .padding(16)
        .alert("Очистить данные браузера?", isPresented: $confirmClearData) {
            Button("Очистить", role: .destructive) {
                coordinator.clearAllBrowsingData()
            }
            Button("Отмена", role: .cancel) {}
        } message: {
            Text("Будут удалены история посещений, cookies и кэш сайтов. Закладки и медиатека Синк в SQLite сохранятся.")
        }
    }

    private var mediaTab: some View {
        Form {
            Section("Brave-движок фонового воспроизведения (macOS)") {
                Toggle("Фоновое аудио на YouTube и веб-плеерах", isOn: $settings.backgroundAudioEnabled)
                Toggle("Защита от App Nap macOS (ProcessInfo Activity)", isOn: $settings.preventAppNapForAudio)
                    .disabled(!settings.backgroundAudioEnabled)
                Toggle("Скрывать неактивность вкладки (Page Visibility API)", isOn: $settings.spoofPageVisibility)
                    .disabled(!settings.backgroundAudioEnabled)
                Toggle("Блокировать автопаузу WebKit при скрытии окна", isOn: $settings.preventWebKitAutoPause)
                    .disabled(!settings.backgroundAudioEnabled)
                Toggle("Сохранять Картинку в картинке (PiP)", isOn: $settings.protectPictureInPicture)
                    .disabled(!settings.backgroundAudioEnabled)
                Toggle("Мост MediaSession / Пункт управления macOS", isOn: $settings.lockScreenNowPlayingBridge)
                    .disabled(!settings.backgroundAudioEnabled)
            }

            Section("Статус") {
                LabeledContent("Защита App Nap") {
                    Text(coordinator.activityManager.statusDescription)
                        .foregroundStyle(coordinator.activityManager.isActivityHeld ? SinkTheme.teal : .secondary)
                }
                LabeledContent("Скрипт фонового звука") {
                    Text("Все фреймы (.atDocumentStart, .page)")
                        .foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
    }

    private var sinkTab: some View {
        Form {
            Section("Встроенное расширение Синк") {
                Toggle("Включить встроенное расширение Синк", isOn: $settings.sinkExtensionEnabled)
                Toggle("Показывать мини-плеер внизу окна", isOn: $settings.sinkMiniPlayerVisible)
                    .disabled(!settings.sinkExtensionEnabled)
                Toggle("Показывать кнопку «+ В Синк» на музыкальных ссылках", isOn: $settings.sinkAutoDetectMusicLinks)
                    .disabled(!settings.sinkExtensionEnabled)
            }

            Section("Локальный сервер и база SQLite") {
                LabeledContent("Адрес сервера") {
                    Text(settings.resolvedSinkBaseURL.absoluteString)
                        .font(.system(.body, design: .monospaced))
                        .foregroundStyle(SinkTheme.teal)
                }
                LabeledContent("Режим хранения") {
                    Text(settings.isUsingEmbeddedLocalServer ? "100% локально на Mac (SQLite)" : "Пользовательский хост")
                        .foregroundStyle(.secondary)
                }
                TextField("Пользовательский URL Синк (пусто = локальный сервер)", text: $settings.sinkHostURL)
                HStack {
                    Button("Открыть панель Синк") {
                        coordinator.openSinkPanel(tab: .player)
                    }
                    Button("Перезагрузить движок Синк") {
                        coordinator.sinkExtension.reloadSinkWebView()
                        coordinator.showToast("Движок Синк перезагружен")
                    }
                }
            }
        }
        .formStyle(.grouped)
    }

    private var privacyTab: some View {
        Form {
            Section("Поиск и отображение") {
                Picker("Поисковая система", selection: $settings.searchEngine) {
                    ForEach(SearchEngine.allCases) { engine in
                        Text(engine.displayName).tag(engine)
                    }
                }
                Toggle("Полная версия сайтов для Mac по умолчанию", isOn: $settings.defaultDesktopMode)
            }

            Section("Защита и блокировка рекламы") {
                Toggle("HTTPS-First (автоматический переход на HTTPS)", isOn: $settings.httpsFirstEnabled)
                Toggle("Блокировка рекламы, трекеров и баннеров (WKContentRuleList)", isOn: $settings.trackerBlockingEnabled)
                Toggle("Блокировка всплывающих окон (popups)", isOn: $settings.blockPopups)

                LabeledContent("Статус правил WebKit") {
                    Text(coordinator.contentBlockerReady ? "Скомпилированы (v6)" : "Загрузка…")
                        .foregroundStyle(.secondary)
                }
            }

            Section("Данные браузера") {
                Button("Очистить историю, cookies и кэш…", role: .destructive) {
                    confirmClearData = true
                }
            }
        }
        .formStyle(.grouped)
    }

    private var aboutTab: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 12) {
                    SinkWaveGlyph(size: 44)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Синк Браузер для macOS")
                            .font(.title3.bold())
                        Text("Нативное macOS-приложение (SwiftUI + AppKit + WKWebView + локальный SQLite)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Divider()

                VStack(alignment: .leading, spacing: 8) {
                    Text("Честная заметка о распространении и YouTube ToS")
                        .font(.headline)
                    Text(
                        "Личная сборка из Xcode и прямое распространение на macOS (например, локальный запуск или нотаризированный DMG вне Mac App Store) не имеют ограничений App Store и работают полностью локально на вашем Mac.\n\n" +
                        "При публикации в публичном Mac App Store важно учитывать правила YouTube ToS и Apple Guideline 5.2.3: не позиционируйте приложение как «бесплатный фоновый плеер YouTube» и не обходите платную подписку YouTube Premium в маркетинговом описании."
                    )
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                }
                .padding(12)
                .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 10))
            }
            .padding(6)
        }
    }
}
