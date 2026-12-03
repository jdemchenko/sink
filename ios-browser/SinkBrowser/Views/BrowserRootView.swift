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

    var body: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                AddressBarView(
                    tab: currentTab,
                    coordinator: coordinator,
                    addressText: $addressText,
                    isEditing: $isEditingAddress
                )

                ZStack(alignment: .top) {
                    if currentTab.isStartPage {
                        StartPageView(coordinator: coordinator, onFocusAddressBar: {
                            addressText = ""
                            isEditingAddress = true
                        })
                    } else {
                        WebViewContainer(tab: currentTab, coordinator: coordinator)
                            .id(currentTab.id)
                    }

                    if let err = currentTab.lastError, !currentTab.isStartPage {
                        pageErrorBanner(err)
                    }

                    if isEditingAddress {
                        OmnibarSuggestionsOverlay(
                            query: addressText,
                            coordinator: coordinator,
                            onSelectURL: { url in
                                isEditingAddress = false
                                tabManager.load(url: url)
                            },
                            onSearchQuery: { query in
                                isEditingAddress = false
                                tabManager.load(input: query)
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
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                if settings.showFloatingSinkMiniPlayer && sink.hasActiveTrack && !isEditingAddress {
                    SinkMiniPlayerBar(
                        sink: sink,
                        backgroundAudioEnabled: settings.backgroundAudioEnabled,
                        onTapExpand: {
                            coordinator.openSinkExtension(tab: .player)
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
                    isSinkPlaying: sink.player.isPlaying
                )
            }

            // Hidden keep-alive host for Sink's persistent audio WKWebView when sheet is closed
            if !coordinator.isSinkExtensionPresented, sink.sinkWebView != nil {
                SinkBackgroundHostView(sink: sink)
                    .frame(width: 1, height: 1)
                    .opacity(0.01)
                    .allowsHitTesting(false)
            }

            if let toast = coordinator.toastMessage {
                Text(toast)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(SinkTheme.ink.opacity(0.94), in: Capsule())
                    .shadow(color: .black.opacity(0.22), radius: 8, y: 4)
                    .padding(.bottom, 74)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .onChange(of: tabManager.selectedTabID) { _ in
            syncAddressTextFromCurrentTab()
            if coordinator.isFindInPageActive {
                coordinator.closeFindInPage()
            }
        }
        .onChange(of: currentTab.url) { _ in
            if !isEditingAddress {
                syncAddressTextFromCurrentTab()
            }
        }
        .sheet(isPresented: $coordinator.isTabSwitcherPresented) {
            TabSwitcherView(coordinator: coordinator, tabManager: tabManager)
        }
        .sheet(isPresented: $coordinator.isSinkExtensionPresented) {
            SinkExtensionSheetView(coordinator: coordinator, sink: sink)
                .presentationDetents([.large, .fraction(0.75)])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $coordinator.isBookmarksHistoryPresented) {
            BookmarksHistoryView(coordinator: coordinator)
        }
        .sheet(isPresented: $coordinator.isDownloadsPresented) {
            DownloadsView(downloadManager: coordinator.downloadManager)
        }
        .sheet(isPresented: $coordinator.isSettingsPresented) {
            SettingsView(coordinator: coordinator, settings: settings)
        }
        .sheet(isPresented: $coordinator.isSecurityPopoverPresented) {
            SecurityPopoverView(tab: currentTab, coordinator: coordinator)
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
                    currentTab.lastError = nil
                    currentTab.webView?.reload()
                }
                .buttonStyle(.borderedProminent)
                .tint(SinkTheme.teal)

                Button("На стартовую") {
                    currentTab.lastError = nil
                    currentTab.url = nil
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
    }
}

/// Keeps Sink's WKWebView attached to the active UIWindow hierarchy off-screen when the extension sheet
/// is dismissed so iOS WebKit does not suspend its audio/YouTube iframe while browsing other tabs.
private struct SinkBackgroundHostView: UIViewRepresentable {
    @ObservedObject var sink: SinkExtensionController

    func makeUIView(context: Context) -> UIView {
        let host = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        attach(to: host)
        return host
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        attach(to: uiView)
    }

    private func attach(to host: UIView) {
        guard let wv = sink.sinkWebView, wv.superview !== host else { return }
        wv.translatesAutoresizingMaskIntoConstraints = true
        wv.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.addSubview(wv)
    }
}
