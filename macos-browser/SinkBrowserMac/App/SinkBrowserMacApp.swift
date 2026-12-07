import AppKit
import SwiftUI

final class SinkMacAppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationWillTerminate(_ notification: Notification) {
        SinkEmbeddedServer.shared.stop()
        Task { @MainActor in
            MacBackgroundActivityManager.shared.releaseMediaActivity()
        }
    }
}

@main
struct SinkBrowserMacApp: App {
    @NSApplicationDelegateAdaptor(SinkMacAppDelegate.self) private var appDelegate
    @StateObject private var coordinator = AppCoordinator()

    var body: some Scene {
        WindowGroup("Синк Браузер") {
            BrowserRootView(coordinator: coordinator)
                .frame(minWidth: 960, minHeight: 640)
                .onOpenURL { url in
                    coordinator.handleIncomingURL(url)
                }
        }
        .defaultSize(width: 1320, height: 860)
        .commands {
            browserCommands
        }

        Settings {
            SettingsView(coordinator: coordinator)
                .frame(width: 680, height: 560)
        }
    }

    @CommandsBuilder
    private var browserCommands: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("Новая вкладка") {
                coordinator.tabManager.createTab(url: nil, isPrivate: false, select: true)
                coordinator.focusAddressBar()
            }
            .keyboardShortcut("t", modifiers: .command)

            Button("Новая приватная вкладка") {
                coordinator.tabManager.createTab(url: nil, isPrivate: true, select: true)
                coordinator.focusAddressBar()
            }
            .keyboardShortcut("n", modifiers: [.command, .shift])

            Button("Открыть закрытую вкладку") {
                coordinator.tabManager.reopenLastClosedTab()
            }
            .keyboardShortcut("t", modifiers: [.command, .shift])
            .disabled(coordinator.tabManager.recentlyClosed.isEmpty)

            Divider()

            Button("Закрыть вкладку") {
                if let tab = coordinator.tabManager.activeTab {
                    coordinator.tabManager.closeTab(tab)
                }
            }
            .keyboardShortcut("w", modifiers: .command)

            Button("Дублировать вкладку") {
                if let tab = coordinator.tabManager.activeTab {
                    coordinator.tabManager.duplicateTab(tab)
                }
            }
            .keyboardShortcut("d", modifiers: [.command, .option])
        }

        CommandMenu("Навигация") {
            Button("Адресная строка") {
                coordinator.focusAddressBar()
            }
            .keyboardShortcut("l", modifiers: .command)

            Divider()

            Button("Назад") {
                coordinator.tabManager.goBack()
            }
            .keyboardShortcut("[", modifiers: .command)
            .disabled(!(coordinator.tabManager.activeTab?.canGoBack ?? false))

            Button("Вперёд") {
                coordinator.tabManager.goForward()
            }
            .keyboardShortcut("]", modifiers: .command)
            .disabled(!(coordinator.tabManager.activeTab?.canGoForward ?? false))

            Button(coordinator.tabManager.activeTab?.isLoading == true ? "Остановить загрузку" : "Обновить страницу") {
                coordinator.tabManager.reloadOrStop()
            }
            .keyboardShortcut("r", modifiers: .command)

            Button("Стартовая страница") {
                coordinator.tabManager.returnActiveTabToStartPage()
            }
            .keyboardShortcut("h", modifiers: [.command, .shift])

            Divider()

            Button("Найти на странице…") {
                if coordinator.tabManager.activeTab?.webView != nil {
                    coordinator.isFindInPagePresented = true
                }
            }
            .keyboardShortcut("f", modifiers: .command)

            Divider()

            Button("Увеличить масштаб") {
                coordinator.tabManager.zoomIn()
            }
            .keyboardShortcut("+", modifiers: .command)

            Button("Уменьшить масштаб") {
                coordinator.tabManager.zoomOut()
            }
            .keyboardShortcut("-", modifiers: .command)

            Button("Фактический размер") {
                coordinator.tabManager.resetZoom()
            }
            .keyboardShortcut("0", modifiers: .command)

            Divider()

            Button("Добавить в закладки") {
                coordinator.toggleBookmarkForActiveTab()
            }
            .keyboardShortcut("d", modifiers: .command)

            Button("Закладки и история") {
                coordinator.isBookmarksPresented.toggle()
            }
            .keyboardShortcut("b", modifiers: [.command, .shift])

            Button("Загрузки") {
                coordinator.isDownloadsPresented.toggle()
            }
            .keyboardShortcut("l", modifiers: [.command, .option])
        }

        CommandMenu("Вкладки") {
            Button("Следующая вкладка") {
                coordinator.tabManager.selectNextTab()
            }
            .keyboardShortcut(.tab, modifiers: .control)

            Button("Предыдущая вкладка") {
                coordinator.tabManager.selectPreviousTab()
            }
            .keyboardShortcut(.tab, modifiers: [.control, .shift])

            Divider()

            ForEach(0..<9, id: \.self) { index in
                Button("Вкладка \(index + 1)") {
                    coordinator.tabManager.selectTab(at: index)
                }
                .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")), modifiers: .command)
            }
        }

        CommandMenu("Синк") {
            Button(coordinator.isSinkPanelPresented ? "Скрыть панель Синк" : "Открыть панель Синк") {
                coordinator.toggleSinkPanel()
            }
            .keyboardShortcut("m", modifiers: [.command, .shift])

            Button("Импортировать текущую ссылку в Синк") {
                coordinator.quickImportCurrentTabToSink()
            }
            .keyboardShortcut("s", modifiers: [.command, .shift])

            Button("Открыть веб-интерфейс Синк во вкладке") {
                coordinator.openSinkWebAppInTab()
            }

            Divider()

            Button(coordinator.sinkExtension.player.isPlaying ? "Пауза (Синк)" : "Воспроизвести (Синк)") {
                coordinator.sinkExtension.togglePlay()
            }
            .keyboardShortcut(.space, modifiers: [.command, .option])
            .disabled(!coordinator.sinkExtension.hasActiveTrack)

            Button("Следующий трек") {
                coordinator.sinkExtension.nextTrack()
            }
            .keyboardShortcut(.rightArrow, modifiers: [.command, .option])
            .disabled(!coordinator.sinkExtension.hasActiveTrack)

            Button("Предыдущий трек") {
                coordinator.sinkExtension.prevTrack()
            }
            .keyboardShortcut(.leftArrow, modifiers: [.command, .option])
            .disabled(!coordinator.sinkExtension.hasActiveTrack)
        }
    }
}
