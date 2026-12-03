import SwiftUI
import WebKit

struct BrowserToolbarView: View {
    @ObservedObject var tab: BrowserTab
    @ObservedObject var coordinator: AppCoordinator
    let tabCount: Int
    let isPrivateMode: Bool
    let isSinkPlaying: Bool
    let isMiniPlayerVisible: Bool

    var body: some View {
        VStack(spacing: 0) {
            Divider()
            HStack {
                // Back (with long-press back-list menu)
                Menu {
                    if let list = tab.webView?.backForwardList.backList.reversed(), !list.isEmpty {
                        ForEach(Array(list.prefix(8)), id: \.self) { item in
                            Button(item.title ?? item.url.absoluteString) {
                                tab.webView?.go(to: item)
                            }
                        }
                    }
                } label: {
                    Image(systemName: "chevron.backward")
                        .font(.title3.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44)
                } primaryAction: {
                    if tab.canGoBack {
                        tab.webView?.goBack()
                    }
                }
                .disabled(!tab.canGoBack)
                .accessibilityLabel("Назад")

                // Forward
                Menu {
                    if let list = tab.webView?.backForwardList.forwardList, !list.isEmpty {
                        ForEach(Array(list.prefix(8)), id: \.self) { item in
                            Button(item.title ?? item.url.absoluteString) {
                                tab.webView?.go(to: item)
                            }
                        }
                    }
                } label: {
                    Image(systemName: "chevron.forward")
                        .font(.title3.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44)
                } primaryAction: {
                    if tab.canGoForward {
                        tab.webView?.goForward()
                    }
                }
                .disabled(!tab.canGoForward)
                .accessibilityLabel("Вперёд")

                // Center: Built-in Синк Extension Button
                Button {
                    coordinator.openSinkExtension(tab: isSinkPlaying ? .player : .library)
                } label: {
                    HStack(spacing: 6) {
                        SinkWaveGlyph(size: 18, color: .white)
                        Text("Синк")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.white)
                        if isSinkPlaying {
                            Circle()
                                .fill(SinkTheme.tealSoft)
                                .frame(width: 6, height: 6)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(
                        isSinkPlaying ? SinkTheme.tealGradient : SinkTheme.brandGradient,
                        in: Capsule()
                    )
                    .overlay(
                        Capsule()
                            .strokeBorder(SinkTheme.tealBright.opacity(0.5), lineWidth: 1)
                    )
                }
                .frame(maxWidth: .infinity)
                .accessibilityLabel("Открыть расширение Синк")

                // Tabs Switcher with live count badge
                Menu {
                    Button {
                        coordinator.tabManager.createTab(isPrivate: false, select: true)
                    } label: {
                        Label("Новая вкладка", systemImage: "plus")
                    }
                    Button {
                        coordinator.tabManager.createTab(isPrivate: true, select: true)
                    } label: {
                        Label("Приватная вкладка", systemImage: "eye.slash")
                    }
                    if !tab.isStartPage {
                        Button(role: .destructive) {
                            coordinator.tabManager.closeTab(tab)
                        } label: {
                            Label("Закрыть текущую", systemImage: "xmark")
                        }
                    }
                } label: {
                    ZStack {
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .strokeBorder(isPrivateMode ? SinkTheme.privatePurple : Color.primary, lineWidth: 1.7)
                            .frame(width: 23, height: 23)
                        Text("\(min(tabCount, 99))")
                            .font(.caption2.weight(.bold).monospacedDigit())
                            .foregroundStyle(isPrivateMode ? SinkTheme.privatePurple : .primary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                } primaryAction: {
                    tab.captureSnapshot()
                    coordinator.isTabSwitcherPresented = true
                }
                .accessibilityLabel("Вкладки: \(tabCount)")

                // Browser More Menu
                Menu {
                    Section {
                        Button {
                            coordinator.tabManager.createTab(isPrivate: false, select: true)
                        } label: {
                            Label("Новая вкладка", systemImage: "plus.square")
                        }

                        if let url = tab.url {
                            let saved = coordinator.bookmarksStore.isBookmarked(url: url)
                            Button {
                                coordinator.bookmarksStore.toggleBookmark(title: tab.title, url: url)
                                coordinator.showToast(saved ? "Удалено из закладок" : "Добавлено в закладки")
                            } label: {
                                Label(
                                    saved ? "Убрать из закладок" : "Добавить в закладки",
                                    systemImage: saved ? "bookmark.slash" : "bookmark"
                                )
                            }

                            Button {
                                coordinator.shareCurrentTab()
                            } label: {
                                Label("Поделиться ссылкой", systemImage: "square.and.arrow.up")
                            }

                            Button {
                                coordinator.openFindInPage()
                            } label: {
                                Label("Найти на странице", systemImage: "doc.text.magnifyingglass")
                            }

                            Button {
                                coordinator.tabManager.toggleDesktopMode(for: tab)
                                coordinator.showToast(tab.isDesktopMode ? "Версия для ПК" : "Мобильная версия")
                            } label: {
                                Label(
                                    tab.isDesktopMode ? "Мобильная версия сайта" : "Версия для ПК",
                                    systemImage: tab.isDesktopMode ? "iphone" : "desktopcomputer"
                                )
                            }
                        }
                    }

                    Section {
                        Button {
                            coordinator.isBookmarksHistoryPresented = true
                        } label: {
                            Label("Закладки и история", systemImage: "book")
                        }

                        Button {
                            coordinator.isDownloadsPresented = true
                        } label: {
                            Label(
                                coordinator.downloadManager.activeCount > 0
                                    ? "Загрузки (\(coordinator.downloadManager.activeCount))"
                                    : "Загрузки",
                                systemImage: "arrow.down.circle"
                            )
                        }

                        Button {
                            coordinator.openSinkExtension(tab: .importLink)
                        } label: {
                            Label("Импорт в Синк", systemImage: "waveform.badge.plus")
                        }

                        Button {
                            let nextVisible = !isMiniPlayerVisible
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                                coordinator.settings.showFloatingSinkMiniPlayer = nextVisible
                            }
                            coordinator.showToast(nextVisible ? "Мини-плеер показан" : "Мини-плеер скрыт")
                        } label: {
                            Label(
                                isMiniPlayerVisible ? "Скрыть мини-плеер" : "Показать мини-плеер",
                                systemImage: isMiniPlayerVisible ? "chevron.down.circle" : "music.note"
                            )
                        }
                    }

                    Section {
                        Button {
                            coordinator.isSettingsPresented = true
                        } label: {
                            Label("Настройки браузера", systemImage: "gearshape")
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.title3.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityLabel("Меню браузера")
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
        }
        .background(.bar)
    }
}
