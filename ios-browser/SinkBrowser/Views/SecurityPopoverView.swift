import SwiftUI
import UIKit

struct SecurityPopoverView: View {
    @ObservedObject var tab: BrowserTab
    @ObservedObject var coordinator: AppCoordinator
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: tab.isStartPage ? "shield.lefthalf.filled" : (tab.isSecureHTTPS ? "lock.shield.fill" : "exclamationmark.triangle.fill"))
                            .font(.title2)
                            .foregroundStyle(tab.isStartPage || tab.isSecureHTTPS ? SinkTheme.tealBright : SinkTheme.warning)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(tab.isStartPage ? "Стартовая страница" : tab.displayHost)
                                .font(.headline)
                            Text(securitySummary)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("Управление страницей") {
                    Toggle(isOn: Binding(
                        get: { coordinator.settings.backgroundAudioEnabled },
                        set: { coordinator.settings.backgroundAudioEnabled = $0 }
                    )) {
                        Label("Фоновый звук (Brave-режим)", systemImage: "waveform.circle")
                    }
                    .tint(SinkTheme.tealBright)

                    if !tab.isStartPage {
                        Toggle(isOn: Binding(
                            get: { tab.isDesktopMode },
                            set: { _ in coordinator.tabManager.toggleDesktopMode(for: tab) }
                        )) {
                            Label("Версия для ПК", systemImage: "desktopcomputer")
                        }
                        .tint(SinkTheme.tealBright)
                    }
                }

                if let url = tab.url {
                    Section("Действия") {
                        Button {
                            UIPasteboard.general.string = url.absoluteString
                            coordinator.showToast("Ссылка скопирована")
                            dismiss()
                        } label: {
                            Label("Скопировать ссылку", systemImage: "doc.on.doc")
                        }

                        Button {
                            dismiss()
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                                coordinator.shareCurrentTab()
                            }
                        } label: {
                            Label("Поделиться", systemImage: "square.and.arrow.up")
                        }

                        if let detected = tab.detectedMusicLink {
                            Button {
                                dismiss()
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                                    coordinator.openSinkExtensionAndImport(urlString: detected.url.absoluteString)
                                }
                            } label: {
                                Label("Импортировать в Синк (\(detected.platform.rawValue))", systemImage: "waveform.badge.plus")
                                    .foregroundStyle(SinkTheme.teal)
                            }
                        }
                    }
                }
            }
            .navigationTitle("Сведения о сайте")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                }
            }
        }
    }

    private var securitySummary: String {
        if tab.isStartPage {
            return "Защищено HTTPS-First и блокировщиком трекеров"
        }
        return tab.isSecureHTTPS
            ? "Защищённое HTTPS-соединение"
            : "Незащищённое HTTP-соединение (данные не шифруются)"
    }
}
