import SwiftUI
import UIKit

struct BrowserRootView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var tabManager: TabManager
    @ObservedObject var settings: BrowserSettings
    @ObservedObject var sink: SinkExtensionController

    @State private var addressText: String = ""
    @State private var isEditingAddress: Bool = false

    init(coordinator: AppCoordinator) {
        self.coordinator = coordinator
        self.tabManager = coordinator.tabManager
        self.settings = coordinator.settings
        self.sink = coordinator.sinkExtension
    }

    private var currentTab: BrowserTab {
        tabManager.currentTab
    }

    private var shouldHostSinkInBackground: Bool {
        sink.sinkWebView != nil || sink.youtubeAccountWebView != nil
    }

    private var isMiniPlayerShowing: Bool {
        settings.showFloatingSinkMiniPlayer && sink.hasActiveTrack && !isEditingAddress
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            // Persistent keep-alive host for Sink's embedded WKWebView behind the opaque browser chrome.
            // Keeps a full viewport frame at opacity 1.0 attached to UIWindow so iOS WebKit never
            // suspends/pauses Sink's audio or YouTube iframe.
            if shouldHostSinkInBackground {
                SinkBackgroundHostView(sink: sink)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                    .zIndex(-1)
            }

            VStack(spacing: 0) {
                AddressBarView(
                    tab: currentTab,
                    coordinator: coordinator,
                    addressText: $addressText,
                    isEditing: $isEditingAddress
                )

                ActiveTabViewportView(
                    tab: currentTab,
                    coordinator: coordinator,
                    addressText: $addressText,
                    isEditingAddress: $isEditingAddress
                )
                .id(currentTab.id)
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                if isMiniPlayerShowing {
                    SinkMiniPlayerBar(
                        sink: sink,
                        backgroundAudioEnabled: settings.backgroundAudioEnabled,
                        onTapExpand: {
                            coordinator.openSinkExtension(tab: .player)
                        },
                        onHide: {
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                                settings.showFloatingSinkMiniPlayer = false
                            }
                            coordinator.showToast("Мини-плеер скрыт · вернуть через кнопку Синка")
                        },
                        onCloseAndStop: {
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                                sink.stopAndClearActiveTrack()
                            }
                            coordinator.showToast("Плеер остановлен")
                        }
                    )
                    .padding(.top, 4)
                    .background(.ultraThinMaterial)
                }

                BrowserToolbarView(
                    tab: currentTab,
                    coordinator: coordinator,
                    tabCount: tabManager.visibleTabs.count,
                    isPrivateMode: tabManager.isPrivateMode,
                    isSinkPlaying: sink.player.isPlaying,
                    hasActiveTrack: sink.hasActiveTrack,
                    isMiniPlayerVisible: settings.showFloatingSinkMiniPlayer
                )
            }
            .animation(.spring(response: 0.28, dampingFraction: 0.88), value: settings.showFloatingSinkMiniPlayer)
            .animation(.spring(response: 0.28, dampingFraction: 0.88), value: sink.hasActiveTrack)
            .background(Color(uiColor: .systemBackground))
            .zIndex(0)

            if let toast = coordinator.toastMessage {
                Text(toast)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(SinkTheme.ink.opacity(0.94), in: Capsule())
                    .shadow(color: .black.opacity(0.22), radius: 8, y: 4)
                    .padding(.bottom, isMiniPlayerShowing ? 136 : 74)
                    .animation(.spring(response: 0.28, dampingFraction: 0.88), value: isMiniPlayerShowing)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .zIndex(10)
            }
        }
        .onChange(of: tabManager.selectedTabID) { _ in
            syncAddressTextFromCurrentTab()
            if coordinator.isFindInPageActive {
                coordinator.closeFindInPage()
            }
        }
        .sheet(isPresented: $coordinator.isTabSwitcherPresented) {
            TabSwitcherView(coordinator: coordinator, tabManager: tabManager)
        }
        .sheet(isPresented: $coordinator.isSinkExtensionPresented) {
            SinkExtensionSheetView(coordinator: coordinator, sink: sink, settings: settings)
                .presentationDetents([.large, .fraction(0.75)])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $coordinator.isBookmarksHistoryPresented) {
            BookmarksHistoryView(
                coordinator: coordinator,
                initialSection: coordinator.bookmarksHistoryInitialTab
            )
        }
        .sheet(isPresented: $coordinator.isDownloadsPresented) {
            DownloadsView(downloadManager: coordinator.downloadManager)
        }
        .sheet(isPresented: $coordinator.isSettingsPresented) {
            SettingsView(coordinator: coordinator, settings: settings)
        }
        .sheet(isPresented: $coordinator.isSecurityPopoverPresented) {
            SecurityPopoverView(tab: currentTab, coordinator: coordinator, settings: settings)
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
        }
        .sheet(
            isPresented: Binding(
                get: { coordinator.shareItems != nil },
                set: { if !$0 { coordinator.shareItems = nil } }
            )
        ) {
            if let items = coordinator.shareItems {
                ShareSheet(items: items)
            }
        }
        .alert(
            coordinator.jsAlertRequest?.title ?? "",
            isPresented: Binding(
                get: { coordinator.jsAlertRequest != nil },
                set: { if !$0 { coordinator.jsAlertRequest = nil } }
            ),
            presenting: coordinator.jsAlertRequest
        ) { req in
            if req.isConfirm {
                Button("Отмена", role: .cancel) {
                    req.onConfirmDone?(false)
                    coordinator.jsAlertRequest = nil
                }
                Button("ОК") {
                    req.onConfirmDone?(true)
                    coordinator.jsAlertRequest = nil
                }
            } else {
                Button("ОК") {
                    req.onAlertDone?()
                    coordinator.jsAlertRequest = nil
                }
            }
        } message: { req in
            Text(req.message)
        }
    }

    private func syncAddressTextFromCurrentTab() {
        addressText = currentTab.url?.absoluteString ?? ""
    }
}

/// Directly observes `BrowserTab` so navigation transitions (`isStartPage`, `url`, `lastError`)
/// immediately swap between `StartPageView` and `WebViewContainer` on every tap or redirect.
private struct ActiveTabViewportView: View {
    @ObservedObject var tab: BrowserTab
    @ObservedObject var coordinator: AppCoordinator
    @Binding var addressText: String
    @Binding var isEditingAddress: Bool

    var body: some View {
        ZStack(alignment: .top) {
            if tab.isStartPage {
                StartPageView(coordinator: coordinator)
            } else {
                WebViewContainer(tab: tab, coordinator: coordinator)
                    .id(tab.id)
            }

            if let err = tab.lastError, !tab.isStartPage {
                pageErrorBanner(err)
            }

            if isEditingAddress {
                OmnibarSuggestionsOverlay(
                    query: addressText,
                    coordinator: coordinator,
                    onSelectURL: { url in
                        isEditingAddress = false
                        coordinator.tabManager.load(url: url, in: tab)
                    },
                    onSearchQuery: { query in
                        isEditingAddress = false
                        coordinator.tabManager.load(input: query, in: tab)
                    },
                    onDismiss: {
                        isEditingAddress = false
                    }
                )
            }

            if coordinator.isFindInPageActive {
                FindInPageBar(coordinator: coordinator)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .onChange(of: tab.url) { newURL in
            if !isEditingAddress {
                addressText = newURL?.absoluteString ?? ""
            }
        }
        .onAppear {
            if !isEditingAddress {
                addressText = tab.url?.absoluteString ?? ""
            }
        }
    }

    private func pageErrorBanner(_ message: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "wifi.exclamationmark")
                .font(.largeTitle)
                .foregroundStyle(SinkTheme.tealBright)
            Text("Не удалось открыть страницу")
                .font(.headline)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            HStack(spacing: 12) {
                Button("Повторить") {
                    tab.lastError = nil
                    if let url = tab.url {
                        tab.webView?.load(URLRequest(url: url))
                    } else {
                        tab.webView?.reload()
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(SinkTheme.teal)

                Button("На стартовую") {
                    tab.returnToStartPage()
                    addressText = ""
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
    }
}

/// Keeps Sink's embedded `WKWebView` attached to the active `UIWindow` hierarchy with a real viewport size
/// behind the browser chrome so iOS WebKit never suspends or auto-pauses Sink's audio/YouTube iframe.
private struct SinkBackgroundHostView: UIViewRepresentable {
    @ObservedObject var sink: SinkExtensionController

    func makeUIView(context: Context) -> UIView {
        let host = UIView(frame: UIScreen.main.bounds)
        host.backgroundColor = .clear
        attach(to: host)
        return host
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        attach(to: uiView)
    }

    private func attach(to host: UIView) {
        let views = [sink.sinkWebView, sink.youtubeAccountWebView].compactMap { $0 }
        for wv in views where wv.superview !== host {
            wv.translatesAutoresizingMaskIntoConstraints = false
            host.addSubview(wv)
            NSLayoutConstraint.activate([
                wv.topAnchor.constraint(equalTo: host.topAnchor),
                wv.bottomAnchor.constraint(equalTo: host.bottomAnchor),
                wv.leadingAnchor.constraint(equalTo: host.leadingAnchor),
                wv.trailingAnchor.constraint(equalTo: host.trailingAnchor),
            ])
        }
    }
}
