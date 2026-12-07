import Foundation
import WebKit

@MainActor
final class TabManager: ObservableObject {
    @Published private(set) var regularTabs: [BrowserTab] = []
    @Published private(set) var privateTabs: [BrowserTab] = []
    @Published var isPrivateMode: Bool = false
    @Published var selectedTabID: UUID
    @Published private(set) var recentlyClosed: [ClosedTabRecord] = []

    weak var coordinator: AppCoordinator?

    private let factory: BrowserWebViewFactory
    private let settings: BrowserSettings
    let httpsPolicy = HTTPSUpgradePolicy()

    var visibleTabs: [BrowserTab] {
        isPrivateMode ? privateTabs : regularTabs
    }

    var currentTab: BrowserTab {
        if let found = visibleTabs.first(where: { $0.id == selectedTabID }) {
            return found
        }
        if let first = visibleTabs.first {
            selectedTabID = first.id
            return first
        }
        let created = createTab(isPrivate: isPrivateMode, select: true)
        return created
    }

    var allActiveWebViews: [WKWebView] {
        (regularTabs + privateTabs).compactMap { $0.webView }
    }

    init(factory: BrowserWebViewFactory, settings: BrowserSettings) {
        self.factory = factory
        self.settings = settings
        let initial = BrowserTab(isPrivate: false, isDesktopMode: settings.defaultDesktopMode)
        self.regularTabs = [initial]
        self.selectedTabID = initial.id
    }

    @discardableResult
    func createTab(url: URL? = nil, isPrivate: Bool? = nil, select: Bool = true) -> BrowserTab {
        let priv = isPrivate ?? isPrivateMode
        let tab = BrowserTab(url: url, isPrivate: priv, isDesktopMode: settings.defaultDesktopMode)
        if priv {
            privateTabs.append(tab)
            if select { isPrivateMode = true }
        } else {
            regularTabs.append(tab)
            if select { isPrivateMode = false }
        }
        if select {
            currentTab.captureSnapshot()
            selectedTabID = tab.id
        }
        if let url {
            load(url: url, in: tab)
        }
        return tab
    }

    func selectTab(_ tab: BrowserTab) {
        currentTab.captureSnapshot()
        isPrivateMode = tab.isPrivate
        selectedTabID = tab.id
    }

    func switchPrivateMode(_ enabled: Bool) {
        currentTab.captureSnapshot()
        isPrivateMode = enabled
        if enabled {
            if let existing = privateTabs.first {
                selectedTabID = existing.id
            } else {
                createTab(isPrivate: true, select: true)
            }
        } else {
            if let existing = regularTabs.first {
                selectedTabID = existing.id
            } else {
                createTab(isPrivate: false, select: true)
            }
        }
    }

    func closeTab(_ tab: BrowserTab) {
        let sourceList = tab.isPrivate ? privateTabs : regularTabs
        guard sourceList.contains(where: { $0.id == tab.id }) else { return }

        if !tab.isPrivate, let url = tab.url {
            recentlyClosed.insert(ClosedTabRecord(url: url, title: tab.title, closedAt: Date()), at: 0)
            if recentlyClosed.count > 20 {
                recentlyClosed = Array(recentlyClosed.prefix(20))
            }
        }
        tab.tearDown()

        if tab.isPrivate {
            privateTabs.removeAll { $0.id == tab.id }
            if selectedTabID == tab.id {
                selectedTabID = privateTabs.last?.id ?? createTab(isPrivate: true, select: true).id
            }
        } else {
            regularTabs.removeAll { $0.id == tab.id }
            if selectedTabID == tab.id {
                selectedTabID = regularTabs.last?.id ?? createTab(isPrivate: false, select: true).id
            }
        }
    }

    func closeAllVisibleTabs() {
        for tab in visibleTabs {
            if !tab.isPrivate, let url = tab.url {
                recentlyClosed.insert(ClosedTabRecord(url: url, title: tab.title, closedAt: Date()), at: 0)
            }
            tab.tearDown()
        }
        if isPrivateMode {
            privateTabs.removeAll()
            createTab(isPrivate: true, select: true)
        } else {
            regularTabs.removeAll()
            createTab(isPrivate: false, select: true)
        }
    }

    func restoreLastClosedTab() {
        guard let last = recentlyClosed.first else { return }
        recentlyClosed.removeFirst()
        createTab(url: last.url, isPrivate: false, select: true)
    }

    func ensureWebView(for tab: BrowserTab, app: AppCoordinator? = nil) -> WKWebView {
        if let existing = tab.webView {
            if existing.navigationDelegate == nil, let resolvedApp = app ?? coordinator {
                let delegate = TabWebViewDelegate(tab: tab, app: resolvedApp)
                tab.delegateRetention = delegate
                existing.navigationDelegate = delegate
                existing.uiDelegate = delegate
            }
            return existing
        }

        let wv = factory.makeBrowserWebView(
            isPrivate: tab.isPrivate,
            isDesktopMode: tab.isDesktopMode,
            settings: settings
        )
        if let resolvedApp = app ?? coordinator {
            let delegate = TabWebViewDelegate(tab: tab, app: resolvedApp)
            tab.delegateRetention = delegate
            wv.navigationDelegate = delegate
            wv.uiDelegate = delegate
        }
        tab.attachWebView(wv)
        return wv
    }

    func load(input: String, in tab: BrowserTab? = nil) {
        let target = tab ?? currentTab
        guard let url = httpsPolicy.resolveInput(
            input,
            searchEngine: settings.searchEngine,
            httpsFirstEnabled: settings.httpsFirstEnabled
        ) else { return }
        load(url: url, in: target)
    }

    func load(url: URL, in tab: BrowserTab? = nil) {
        let target = tab ?? currentTab
        var finalURL = url
        if let upgraded = httpsPolicy.shouldUpgradeToHTTPS(url, httpsFirstEnabled: settings.httpsFirstEnabled) {
            finalURL = upgraded
            settings.httpsUpgradesCount += 1
        }
        target.lastError = nil
        target.url = finalURL
        target.isStartPage = false
        target.isSecureHTTPS = finalURL.scheme?.lowercased() == "https"
        target.detectedMusicLink = MusicLinkDetector.detect(url: finalURL)

        let wv = ensureWebView(for: target)
        wv.load(URLRequest(url: finalURL))
    }

    func toggleDesktopMode(for tab: BrowserTab) {
        tab.isDesktopMode.toggle()
        guard let wv = tab.webView else { return }
        factory.applyUserAgent(to: wv, desktopMode: tab.isDesktopMode)
        wv.reload()
    }

    func updateMediaIndicator(for webView: WKWebView, isPlaying: Bool) {
        for tab in (regularTabs + privateTabs) where tab.webView === webView {
            tab.isPlayingMedia = isPlaying
        }
    }
}
