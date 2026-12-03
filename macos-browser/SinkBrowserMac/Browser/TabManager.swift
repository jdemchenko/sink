import Combine
import Foundation
import WebKit

@MainActor
final class TabManager: ObservableObject {
    @Published private(set) var regularTabs: [BrowserTab] = []
    @Published private(set) var privateTabs: [BrowserTab] = []
    @Published var isPrivateMode: Bool = false
    @Published var selectedRegularTabId: UUID?
    @Published var selectedPrivateTabId: UUID?
    @Published private(set) var recentlyClosed: [(title: String, url: URL)] = []

    private let settings: BrowserSettings
    private let webViewFactory: BrowserWebViewFactory
    private let httpsPolicy: HTTPSUpgradePolicy
    private var tabDelegates: [UUID: TabWebViewDelegate] = [:]
    private var tabChangeCancellable: AnyCancellable?

    weak var historyStore: HistoryStore?
    weak var downloadManager: DownloadManager?
    weak var contentBlocker: ContentBlockerManager?
    var onHTTPSUpgraded: (() -> Void)?
    var onPopupBlocked: (() -> Void)?

    var tabs: [BrowserTab] {
        isPrivateMode ? privateTabs : regularTabs
    }

    var allTabs: [BrowserTab] {
        regularTabs + privateTabs
    }

    var allWebViews: [WKWebView] {
        allTabs.compactMap(\.webView)
    }

    var activeTab: BrowserTab? {
        if isPrivateMode {
            if let id = selectedPrivateTabId, let tab = privateTabs.first(where: { $0.id == id }) {
                return tab
            }
            return privateTabs.first
        } else {
            if let id = selectedRegularTabId, let tab = regularTabs.first(where: { $0.id == id }) {
                return tab
            }
            return regularTabs.first
        }
    }

    init(
        settings: BrowserSettings,
        webViewFactory: BrowserWebViewFactory,
        httpsPolicy: HTTPSUpgradePolicy
    ) {
        self.settings = settings
        self.webViewFactory = webViewFactory
        self.httpsPolicy = httpsPolicy

        let initial = BrowserTab(url: nil, isPrivate: false, isDesktopMode: settings.defaultDesktopMode)
        regularTabs = [initial]
        selectedRegularTabId = initial.id
        observeActiveTab()
    }

    @discardableResult
    func createTab(
        url: URL? = nil,
        isPrivate: Bool? = nil,
        select: Bool = true,
        existingConfiguration: WKWebViewConfiguration? = nil
    ) -> BrowserTab {
        let priv = isPrivate ?? isPrivateMode
        let tab = BrowserTab(url: url, isPrivate: priv, isDesktopMode: settings.defaultDesktopMode)

        if priv {
            privateTabs.append(tab)
            if select {
                isPrivateMode = true
                selectedPrivateTabId = tab.id
            }
        } else {
            regularTabs.append(tab)
            if select {
                isPrivateMode = false
                selectedRegularTabId = tab.id
            }
        }

        if let url {
            let webView = ensureWebView(for: tab, existingConfiguration: existingConfiguration)
            let loadURL = httpsPolicy.shouldUpgradeToHTTPS(url, httpsFirstEnabled: settings.httpsFirstEnabled) ?? url
            webView.load(URLRequest(url: loadURL))
        } else if let existingConfiguration {
            _ = ensureWebView(for: tab, existingConfiguration: existingConfiguration)
        }

        observeActiveTab()
        return tab
    }

    func selectTab(_ tab: BrowserTab) {
        activeTab?.captureSnapshot()
        if tab.isPrivate {
            isPrivateMode = true
            selectedPrivateTabId = tab.id
        } else {
            isPrivateMode = false
            selectedRegularTabId = tab.id
        }
        observeActiveTab()
    }

    func selectTab(at index: Int) {
        let list = tabs
        guard list.indices.contains(index) else { return }
        selectTab(list[index])
    }

    func selectNextTab() {
        let list = tabs
        guard list.count > 1, let active = activeTab, let idx = list.firstIndex(where: { $0.id == active.id }) else { return }
        let next = list[(idx + 1) % list.count]
        selectTab(next)
    }

    func selectPreviousTab() {
        let list = tabs
        guard list.count > 1, let active = activeTab, let idx = list.firstIndex(where: { $0.id == active.id }) else { return }
        let prev = list[(idx - 1 + list.count) % list.count]
        selectTab(prev)
    }

    func setPrivateMode(_ enabled: Bool) {
        activeTab?.captureSnapshot()
        isPrivateMode = enabled
        if enabled && privateTabs.isEmpty {
            createTab(url: nil, isPrivate: true, select: true)
        } else if !enabled && regularTabs.isEmpty {
            createTab(url: nil, isPrivate: false, select: true)
        }
        observeActiveTab()
    }

    func closeTab(_ tab: BrowserTab) {
        if !tab.isPrivate, let url = tab.url {
            recentlyClosed.insert((title: tab.displayTitle, url: url), at: 0)
            if recentlyClosed.count > 20 {
                recentlyClosed = Array(recentlyClosed.prefix(20))
            }
        }

        tabDelegates.removeValue(forKey: tab.id)
        tab.destroy()

        if tab.isPrivate {
            let removedIdx = privateTabs.firstIndex(where: { $0.id == tab.id })
            privateTabs.removeAll { $0.id == tab.id }
            if selectedPrivateTabId == tab.id {
                if let idx = removedIdx, !privateTabs.isEmpty {
                    selectedPrivateTabId = privateTabs[min(idx, privateTabs.count - 1)].id
                } else {
                    selectedPrivateTabId = privateTabs.last?.id
                }
            }
            if privateTabs.isEmpty {
                createTab(url: nil, isPrivate: true, select: true)
            }
        } else {
            let removedIdx = regularTabs.firstIndex(where: { $0.id == tab.id })
            regularTabs.removeAll { $0.id == tab.id }
            if selectedRegularTabId == tab.id {
                if let idx = removedIdx, !regularTabs.isEmpty {
                    selectedRegularTabId = regularTabs[min(idx, regularTabs.count - 1)].id
                } else {
                    selectedRegularTabId = regularTabs.last?.id
                }
            }
            if regularTabs.isEmpty {
                createTab(url: nil, isPrivate: false, select: true)
            }
        }
        observeActiveTab()
    }

    func closeOtherTabs(keeping keepTab: BrowserTab) {
        let toClose = tabs.filter { $0.id != keepTab.id && !$0.isPinned }
        for tab in toClose {
            closeTab(tab)
        }
        selectTab(keepTab)
    }

    func duplicateTab(_ tab: BrowserTab) {
        createTab(url: tab.url, isPrivate: tab.isPrivate, select: true)
    }

    func togglePin(_ tab: BrowserTab) {
        tab.isPinned.toggle()
        sortPinnedFirst(isPrivate: tab.isPrivate)
        objectWillChange.send()
    }

    private func sortPinnedFirst(isPrivate: Bool) {
        if isPrivate {
            privateTabs = privateTabs.filter(\.isPinned) + privateTabs.filter { !$0.isPinned }
        } else {
            regularTabs = regularTabs.filter(\.isPinned) + regularTabs.filter { !$0.isPinned }
        }
    }

    func closeAllTabs(inPrivate: Bool) {
        let list = inPrivate ? privateTabs : regularTabs
        for tab in list {
            tabDelegates.removeValue(forKey: tab.id)
            tab.destroy()
        }
        if inPrivate {
            privateTabs.removeAll()
            selectedPrivateTabId = nil
            createTab(url: nil, isPrivate: true, select: true)
        } else {
            regularTabs.removeAll()
            selectedRegularTabId = nil
            createTab(url: nil, isPrivate: false, select: true)
        }
    }

    func reopenLastClosedTab() {
        guard let last = recentlyClosed.first else { return }
        recentlyClosed.removeFirst()
        createTab(url: last.url, isPrivate: false, select: true)
    }

    func navigateActiveTab(to input: String) {
        guard let url = httpsPolicy.resolveInput(
            input,
            searchEngine: settings.searchEngine,
            httpsFirstEnabled: settings.httpsFirstEnabled
        ) else { return }
        navigateActiveTab(to: url)
    }

    func navigateActiveTab(to url: URL) {
        let tab = activeTab ?? createTab(url: nil, select: true)
        tab.lastErrorMessage = nil
        let targetURL = httpsPolicy.shouldUpgradeToHTTPS(url, httpsFirstEnabled: settings.httpsFirstEnabled) ?? url
        let webView = ensureWebView(for: tab)
        tab.url = targetURL
        tab.detectedMusicLink = MusicLinkDetector.detect(url: targetURL)
        webView.load(URLRequest(url: targetURL))
        observeActiveTab()
    }

    func returnActiveTabToStartPage() {
        guard let tab = activeTab else { return }
        tab.webView?.stopLoading()
        tabDelegates.removeValue(forKey: tab.id)
        tab.destroy()
        tab.url = nil
        tab.title = ""
        tab.canGoBack = false
        tab.canGoForward = false
        tab.isLoading = false
        tab.estimatedProgress = 0
        tab.lastErrorMessage = nil
        tab.detectedMusicLink = nil
        objectWillChange.send()
    }

    func goBack() {
        activeTab?.webView?.goBack()
    }

    func goForward() {
        activeTab?.webView?.goForward()
    }

    func reloadOrStop() {
        guard let tab = activeTab, let wv = tab.webView else { return }
        if tab.isLoading {
            wv.stopLoading()
        } else {
            tab.lastErrorMessage = nil
            wv.reload()
        }
    }

    func zoomIn() {
        guard let tab = activeTab else { return }
        tab.setZoom(tab.pageZoom + 0.1)
    }

    func zoomOut() {
        guard let tab = activeTab else { return }
        tab.setZoom(tab.pageZoom - 0.1)
    }

    func resetZoom() {
        activeTab?.setZoom(1.0)
    }

    func toggleDesktopModeForActiveTab() {
        guard let tab = activeTab else { return }
        tab.isDesktopMode.toggle()
        if let wv = tab.webView {
            wv.configuration.defaultWebpagePreferences.preferredContentMode = tab.isDesktopMode ? .desktop : .mobile
            wv.customUserAgent = tab.isDesktopMode ? nil : BrowserWebViewFactory.mobileSafariUserAgent
            wv.reload()
        }
    }

    func ensureWebView(
        for tab: BrowserTab,
        existingConfiguration: WKWebViewConfiguration? = nil
    ) -> WKWebView {
        if let existing = tab.webView {
            return existing
        }
        let webView = webViewFactory.makeWebView(for: tab, existingConfiguration: existingConfiguration)
        let delegate = TabWebViewDelegate(
            tab: tab,
            tabManager: self,
            settings: settings,
            httpsPolicy: httpsPolicy,
            historyStore: historyStore,
            downloadManager: downloadManager,
            contentBlocker: contentBlocker
        )
        tabDelegates[tab.id] = delegate
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate
        tab.attachWebView(webView)
        return webView
    }

    func updateContentBlockerAcrossTabs(enabled: Bool) {
        guard let contentBlocker else { return }
        for tab in allTabs {
            guard let controller = tab.webView?.configuration.userContentController else { continue }
            controller.removeAllContentRuleLists()
            if enabled, let ruleList = contentBlocker.compiledRuleList {
                controller.add(ruleList)
            }
        }
        contentBlocker.pushSettings(settings, to: allWebViews)
    }

    func updatePopupBlockingAcrossTabs(enabled: Bool) {
        for tab in allTabs {
            tab.webView?.configuration.preferences.javaScriptCanOpenWindowsAutomatically = !enabled
        }
        contentBlocker?.pushSettings(settings, to: allWebViews)
    }

    private func observeActiveTab() {
        tabChangeCancellable = activeTab?.objectWillChange.sink { [weak self] _ in
            self?.objectWillChange.send()
        }
    }
}
