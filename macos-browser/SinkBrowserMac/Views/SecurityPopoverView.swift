import AppKit
import SwiftUI

struct SecurityPopoverView: View {
    @ObservedObject var coordinator: AppCoordinator

    private var activeTab: BrowserTab? { coordinator.tabManager.activeTab }
    private var url: URL? { activeTab?.url }
    private var isHTTPS: Bool {
        url?.scheme?.lowercased() == "https" && (activeTab?.hasOnlySecureContent ?? true)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Image(systemName: isHTTPS ? "lock.shield.fill" : "exclamationmark.shield.fill")
                    .font(.system(size: 22))
                    .foregroundStyle(isHTTPS ? SinkTheme.teal : SinkTheme.warning)

                VStack(alignment: .leading, spacing: 2) {
                    Text(url?.host ?? "Стартовая страница")
                        .font(.system(size: 13.5, weight: .bold))
                        .lineLimit(1)
                    Text(connectionSubtitle)
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                }
            }

            Divider()

            Toggle(isOn: Binding(
                get: { coordinator.settings.trackerBlockingEnabled },
                set: { coordinator.settings.trackerBlockingEnabled = $0 }
            )) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Блокировщик рекламы и трекеров")
                        .font(.system(size: 12.5, weight: .medium))
                    Text("Заблокировано: \(coordinator.blockedAdsCount)")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
            }

            Toggle(isOn: Binding(
                get: { coordinator.settings.backgroundAudioEnabled },
                set: { coordinator.settings.backgroundAudioEnabled = $0 }
            )) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Фоновое воспроизведение аудио")
                        .font(.system(size: 12.5, weight: .medium))
                    Text(coordinator.activityManager.statusDescription)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
            }

            if let tab = activeTab, tab.url != nil {
                Divider()

                VStack(spacing: 6) {
                    actionButton(
                        title: tab.isDesktopMode ? "Открыть мобильную версию" : "Открыть полную версию для Mac",
                        icon: tab.isDesktopMode ? "iphone" : "desktopcomputer"
                    ) {
                        coordinator.tabManager.toggleDesktopModeForActiveTab()
                        coordinator.isSecurityPopoverPresented = false
                    }

                    actionButton(title: "Скопировать ссылку", icon: "doc.on.doc") {
                        if let abs = tab.url?.absoluteString {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(abs, forType: .string)
                            coordinator.showToast("Ссылка скопирована")
                        }
                        coordinator.isSecurityPopoverPresented = false
                    }

                    if coordinator.settings.sinkExtensionEnabled {
                        actionButton(title: "Импортировать страницу в Синк", icon: "plus.circle.fill") {
                            coordinator.isSecurityPopoverPresented = false
                            coordinator.quickImportCurrentTabToSink()
                        }
                    }

                    actionButton(title: "Найти на странице (⌘F)", icon: "magnifyingglass") {
                        coordinator.isSecurityPopoverPresented = false
                        coordinator.isFindInPagePresented = true
                    }
                }
            }
        }
        .padding(14)
        .frame(width: 310)
    }

    private var connectionSubtitle: String {
        guard let url else { return "Встроенная страница браузера" }
        if let host = url.host?.lowercased(), host == "127.0.0.1" || host == "localhost" {
            return "Локальный встроенный сервер Синк"
        }
        if isHTTPS {
            return "Защищённое HTTPS-соединение"
        }
        return "Незащищённое HTTP-соединение"
    }

    private func actionButton(title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .frame(width: 16)
                    .foregroundStyle(SinkTheme.teal)
                Text(title)
                    .font(.system(size: 12.5))
                Spacer()
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
