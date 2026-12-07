import AppKit
import SwiftUI
import WebKit

struct BrowserRootView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var tabManager: TabManager
    @ObservedObject var sinkExtension: SinkExtensionController
    @ObservedObject var settings: BrowserSettings

    init(coordinator: AppCoordinator) {
        self.coordinator = coordinator
        self.tabManager = coordinator.tabManager
        self.sinkExtension = coordinator.sinkExtension
        self.settings = coordinator.settings
    }

    private var activeTab: BrowserTab? {
        tabManager.activeTab
    }

    private var showMiniPlayer: Bool {
        settings.sinkExtensionEnabled &&
        settings.sinkMiniPlayerVisible &&
        sinkExtension.hasActiveTrack &&
        !(coordinator.isSinkPanelPresented && sinkExtension.selectedTab == .player)
    }

    var body: some View {
        ZStack {
            // Keep Sink's persistent local WebView (and optional signed-in 18+ YouTube WebView)
            // attached to the live NSWindow hierarchy so WebKit never suspends background audio.
            if settings.sinkExtensionEnabled, let sinkWV = sinkExtension.sinkWebView {
                SinkBackgroundHostView(
                    sinkWebView: sinkWV,
                    youtubeAccountWebView: sinkExtension.youtubeAccountWebView
                )
                .frame(width: 320, height: 200)
                .opacity(0.001)
                .allowsHitTesting(false)
            }

            VStack(spacing: 0) {
                TabStripView(coordinator: coordinator, tabManager: tabManager)
                Divider()
                DesktopToolbarView(coordinator: coordinator, tabManager: tabManager)

                // Thin page load progress indicator
                if let tab = activeTab, tab.isLoading {
                    ProgressView(value: max(0.05, tab.estimatedProgress))
                        .progressViewStyle(.linear)
                        .tint(tabManager.isPrivateMode ? SinkTheme.privatePurple : SinkTheme.teal)
                        .frame(height: 2)
                } else {
                    Divider()
                }

                // Main desktop split: web viewport + optional collapsible right Sink Extension panel
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        mainViewport
                            .frame(maxWidth: .infinity, maxHeight: .infinity)

                        if showMiniPlayer {
                            Divider()
                            SinkMiniPlayerBar(coordinator: coordinator, sink: sinkExtension)
                                .transition(.move(edge: .bottom).combined(with: .opacity))
                        }
                    }

                    if coordinator.isSinkPanelPresented && settings.sinkExtensionEnabled {
                        Divider()
                        SinkExtensionPanelView(coordinator: coordinator, sink: sinkExtension)
                            .frame(width: 372)
                            .transition(.move(edge: .trailing))
                    }
                }
            }

            // Toast banner
            if let message = coordinator.toastMessage {
                VStack {
                    Spacer()
                    Text(message)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(SinkTheme.ink.opacity(0.92), in: Capsule())
                        .shadow(color: .black.opacity(0.2), radius: 8, y: 4)
                        .padding(.bottom, showMiniPlayer ? 70 : 20)
                }
                .allowsHitTesting(false)
                .transition(.opacity.combined(with: .scale(scale: 0.96)))
            }
        }
        .animation(.easeInOut(duration: 0.16), value: coordinator.isSinkPanelPresented)
        .animation(.easeInOut(duration: 0.16), value: showMiniPlayer)
        .animation(.easeInOut(duration: 0.16), value: coordinator.toastMessage)
        .sheet(isPresented: $coordinator.isOnboardingPresented) {
            OnboardingView(coordinator: coordinator)
        }
        .onChange(of: tabManager.activeTab?.id) { _, _ in
            if coordinator.isFindInPagePresented {
                coordinator.isFindInPagePresented = false
            }
        }
    }

    @ViewBuilder
    private var mainViewport: some View {
        ZStack(alignment: .topTrailing) {
            if let tab = activeTab {
                if tab.isStartPage {
                    StartPageView(coordinator: coordinator)
                } else if let webView = tab.webView {
                    WebViewContainer(webView: webView)
                        .overlay(alignment: .top) {
                            if let errorMessage = tab.lastErrorMessage {
                                errorBanner(message: errorMessage)
                            }
                        }
                } else {
                    StartPageView(coordinator: coordinator)
                }
            } else {
                StartPageView(coordinator: coordinator)
            }

            if coordinator.isFindInPagePresented, let webView = activeTab?.webView {
                FindInPageBar(
                    webView: webView,
                    mediaEngine: coordinator.mediaEngine,
                    isPresented: $coordinator.isFindInPagePresented
                )
                .padding(.top, 12)
                .padding(.trailing, 16)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
    }

    private func errorBanner(message: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "wifi.exclamationmark")
                .foregroundStyle(SinkTheme.warning)
            Text(message)
                .font(.system(size: 12))
                .lineLimit(2)
            Spacer()
            Button("Повторить") {
                tabManager.reloadOrStop()
            }
            .buttonStyle(.borderedProminent)
            .tint(SinkTheme.teal)
            .controlSize(.small)

            Button("На главную") {
                tabManager.returnActiveTabToStartPage()
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(SinkTheme.warning.opacity(0.4), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.12), radius: 8, y: 4)
        .padding(14)
    }
}

/// Keeps the hidden Sink SPA `WKWebView` (and optional signed-in 18+ YouTube `WKWebView`)
/// mounted in the live AppKit window hierarchy so WebKit never suspends JS timers or audio.
private struct SinkBackgroundHostView: NSViewRepresentable {
    let sinkWebView: WKWebView
    let youtubeAccountWebView: WKWebView?

    func makeNSView(context: Context) -> NSView {
        let host = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 200))
        attach(sinkWebView, youtubeAccountWebView, to: host)
        return host
    }

    func updateNSView(_ host: NSView, context: Context) {
        attach(sinkWebView, youtubeAccountWebView, to: host)
    }

    private func attach(_ sinkWV: WKWebView, _ ytWV: WKWebView?, to host: NSView) {
        if sinkWV.superview !== host {
            sinkWV.removeFromSuperview()
            sinkWV.frame = host.bounds
            sinkWV.autoresizingMask = [.width, .height]
            host.addSubview(sinkWV)
        }
        if let ytWV, ytWV.superview !== host {
            ytWV.removeFromSuperview()
            ytWV.frame = host.bounds
            ytWV.autoresizingMask = [.width, .height]
            host.addSubview(ytWV)
        }
    }
}
