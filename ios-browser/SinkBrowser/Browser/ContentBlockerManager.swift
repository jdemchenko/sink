import Foundation
import WebKit

/// Compiles and caches a comprehensive native WebKit Content Rule List (`WKContentRuleList`)
/// plus a companion cosmetic/YouTube ad-blocker script (`AdBlockerScript.js`) to block global &
/// Russian ad networks, pop-unders, trackers, and YouTube ads without breaking Sink playback.
@MainActor
final class ContentBlockerManager: NSObject, WKScriptMessageHandler {
    nonisolated static let adBlockerBridgeHandlerName = "sinkAdBlockerBridge"

    private static let ruleListID = "bot.grok.sink.browser.adblocker.v8"
    private static let legacyRuleListIDs = [
        "bot.grok.sink.browser.trackers.v1",
        "bot.grok.sink.browser.trackers.v2",
        "bot.grok.sink.browser.trackers.v3",
        "bot.grok.sink.browser.adblocker.v4",
        "bot.grok.sink.browser.adblocker.v5",
        "bot.grok.sink.browser.adblocker.v6",
        "bot.grok.sink.browser.adblocker.v7",
    ]

    private(set) var compiledRuleList: WKContentRuleList?
    private let adBlockerScriptSource: String
    private var prepareTask: Task<WKContentRuleList?, Never>?

    var onAdBlocked: ((Int) -> Void)?

    override init() {
        self.adBlockerScriptSource = Self.loadAdBlockerScript()
        super.init()
    }

    func prepareRuleListIfNeeded() async -> WKContentRuleList? {
        if let compiledRuleList { return compiledRuleList }
        if let prepareTask { return await prepareTask.value }

        let task = Task<WKContentRuleList?, Never> { @MainActor [weak self] in
            guard let self, let store = WKContentRuleListStore.default() else { return nil }

            // Clean up legacy rule lists asynchronously so stale rules never linger on disk.
            for legacyID in Self.legacyRuleListIDs {
                try? await store.removeContentRuleList(forIdentifier: legacyID)
            }

            if let existing = try? await store.contentRuleList(forIdentifier: Self.ruleListID) {
                self.compiledRuleList = existing
                return existing
            }

            do {
                let compiled = try await store.compileContentRuleList(
                    forIdentifier: Self.ruleListID,
                    encodedContentRuleList: Self.adBlockRulesJSON
                )
                self.compiledRuleList = compiled
                return compiled
            } catch {
                print("[ContentBlockerManager] Rule compile failed: \(error)")
                return nil
            }
        }
        self.prepareTask = task
        let result = await task.value
        self.prepareTask = nil
        return result
    }

    func makeAdBlockerUserScript(settings: BrowserSettings) -> WKUserScript {
        let enabledFlag = settings.trackerBlockingEnabled ? "true" : "false"
        let popupsFlag = settings.blockPopups ? "true" : "false"
        let bootstrap = """
        window.__sinkAdBlockerInitialEnabled = \(enabledFlag);
        window.__sinkAdBlockerBlockPopups = \(popupsFlag);
        \(adBlockerScriptSource)
        """
        // Inject into ALL frames (`forMainFrameOnly: false`) so embedded YouTube iframes
        // also receive ad-stripping & live toggle updates; `AdBlockerScript.js` skips loopback
        // main frames (`127.0.0.1`/`localhost`) while still protecting child YouTube embeds.
        return WKUserScript(
            source: bootstrap,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: false,
            in: .page
        )
    }

    func pushSettings(_ settings: BrowserSettings, to webViews: [WKWebView]) {
        let enabled = settings.trackerBlockingEnabled ? "true" : "false"
        let popups = settings.blockPopups ? "true" : "false"
        // Update top frame (if installed) AND broadcast down to any child iframes (e.g. YouTube embed inside Sink).
        let js = """
        (function(){
          if (window.__sinkAdBlocker && window.__sinkAdBlocker.setEnabled) {
            window.__sinkAdBlocker.setEnabled(\(enabled), \(popups));
          }
          try {
            var frames = document.querySelectorAll('iframe');
            for (var i = 0; i < frames.length; i++) {
              try {
                frames[i].contentWindow.postMessage({ __sinkAdBlockerCmd: 'setEnabled', enabled: \(enabled), blockPopups: \(popups) }, '*');
              } catch (e) {}
            }
          } catch (e) {}
        })();
        """
        for webView in webViews {
            webView.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
        }
    }

    /// Fast host check used by `TabWebViewDelegate.createWebViewWith` to block clickjack/pop-under tabs.
    nonisolated static func isKnownAdOrPopupHost(_ rawHost: String) -> Bool {
        let host = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !host.isEmpty else { return false }
        for domain in popupAndAdHostSuffixes {
            if host == domain || host.hasSuffix("." + domain) {
                return true
            }
        }
        return false
    }

    private nonisolated static let popupAndAdHostSuffixes: [String] = [
        "doubleclick.net",
        "googlesyndication.com",
        "googleadservices.com",
        "popads.net",
        "popcash.net",
        "propellerads.com",
        "adsterra.com",
        "highperformanceformat.com",
        "exoclick.com",
        "exosrv.com",
        "juicyads.com",
        "trafficjunky.com",
        "admaven.com",
        "hilltopads.net",
        "clickadu.com",
        "onclickalgo.com",
        "monetag.com",
        "galaksion.com",
        "richads.com",
        "evadav.com",
        "pushground.com",
        "adcash.com",
        "ero-advertising.com",
        "taboola.com",
        "outbrain.com",
        "mgid.com",
        "yabs.yandex.ru",
        "an.yandex.ru",
        "ads.adfox.ru",
        "ad.adriver.ru",
        "ad.mail.ru",
        "r.mradx.net",
        "directadvert.ru",
        "marketgid.com",
        "advmaker.net",
        "advmaker.ru",
        "videoroll.net",
        "videonow.ru",
        "adwise.agency",
        "beseed.ru",
        "pladform.ru",
        "trafmag.com",
        "kadam.net",
        "octoclick.com",
        "adskeeper.com",
        "adskeeper.co.uk",
        "clickstar.me",
        "dao.ad",
        "admixer.net",
        "franecki.net",
        "al-ad.com",
        "al-ad.net",
        "bidgear.com",
        "rtbsystem.com",
        "adspyglass.com",
        "trafficstars.com",
        "exdynsrv.com",
        "realsrv.com",
        "tsyndicate.com",
        "onclickmax.com",
        "onclickperformance.com",
        "onclkds.com",
        "propush.me",
        "moevideo.biz",
        "moevideo.net",
        "viqeo.tv",
        "nativeroll.tv",
    ]

    // MARK: - WKScriptMessageHandler

    nonisolated func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == Self.adBlockerBridgeHandlerName,
              let dict = message.body as? [String: Any],
              (dict["type"] as? String) == "adBlocked"
        else { return }
        let count = max(1, min(100, (dict["count"] as? NSNumber)?.intValue ?? 1))
        Task { @MainActor [weak self] in
            self?.onAdBlocked?(count)
        }
    }

    private static func loadAdBlockerScript() -> String {
        if let url = Bundle.main.url(forResource: "AdBlockerScript", withExtension: "js"),
           let src = try? String(contentsOf: url, encoding: .utf8) {
            return src
        }
        return ""
    }

    // MARK: - WebKit Content Rule List Builder (Strict DFA Subset — ZERO `|` Disjunctions)

    private nonisolated static let loopbackUnlessDomains = ["*127.0.0.1", "*localhost"]

    private nonisolated static let yandexUnlessDomains = [
        "*passport.yandex.ru",
        "*music.yandex.ru",
        "*music.yandex.com",
        "*127.0.0.1",
        "*localhost",
    ]

    private nonisolated static let streamingIfDomains = [
        "*hdrezka.film",
        "*hdrezka.ag",
        "*hdrezka.me",
        "*hdrezka.co",
        "*hdrezka.cm",
        "*hdrezka.tv",
        "*hdrezka.sh",
        "*hdrezka.ac",
        "*hdrezka.website",
        "*rezka.ag",
        "*rezka.fi",
        "*rezka.cc",
        "*rezka.me",
        "*rezka-ua.tv",
        "*voidboost.tv",
        "*voidboost.net",
        "*voidboost.cc",
        "*alloha.tv",
        "*kodik.info",
        "*kodik.cc",
        "*collaps.org",
        "*hdvb.cc",
        "*ashdi.vip",
        "*bazon.cc",
        "*videocdn.tv",
    ]

    private nonisolated static let thirdPartyAdDomains: [String] = [
        // Google / Programmatic / SSP
        "doubleclick.net",
        "googlesyndication.com",
        "googleadservices.com",
        "adservice.google.com",
        "adservice.google.ru",
        "imasdk.googleapis.com",
        "2mdn.net",
        "criteo.com",
        "criteo.net",
        "pubmatic.com",
        "rubiconproject.com",
        "openx.net",
        "adnxs.com",
        "casalemedia.com",
        "indexww.com",
        "advertising.com",
        "adform.net",
        "adsrvr.org",
        "smartadserver.com",
        "amazon-adsystem.com",
        "media.net",
        "sharethrough.com",
        "triplelift.com",
        "yieldmo.com",
        "gumgum.com",
        "teads.tv",
        "bidswitch.net",
        "33across.com",
        "contextweb.com",
        "sovrn.com",
        "lijit.com",
        // Native / Widget / Video ad networks
        "taboola.com",
        "outbrain.com",
        "revcontent.com",
        "mgid.com",
        "zergnet.com",
        "dianomi.com",
        "nativo.com",
        "connatix.com",
        "primis.tech",
        "anyclip.com",
        "undertone.com",
        "zemanta.com",
        // Russian / CIS ad & video preroll networks
        "ad.mail.ru",
        "r.mradx.net",
        "target.my.com",
        "ads.vk.com",
        "ad.adriver.ru",
        "content.adriver.ru",
        "adriver.ru",
        "dsp.rambler.ru",
        "ad.rambler.ru",
        "ssp.rambler.ru",
        "sape.ru",
        "soloway.ru",
        "betweendigital.com",
        "hybrid.ai",
        "buzzoola.com",
        "moevideo.biz",
        "moevideo.net",
        "viqeo.tv",
        "nativeroll.tv",
        "relap.io",
        "smi2.ru",
        "smi2.net",
        "directadvert.ru",
        "marketgid.com",
        "lentainform.com",
        "redtram.com",
        "videoroll.net",
        "videonow.ru",
        "advmaker.net",
        "advmaker.ru",
        "adwise.agency",
        "adforce.ru",
        "beseed.ru",
        "pladform.ru",
        "vidoomy.com",
        "aniview.com",
        "springserve.com",
        "vidazoo.com",
        "getintent.com",
        "adhigh.net",
        "rutarget.ru",
        "bumlam.com",
        "am15.net",
        "kadam.net",
        "bodyclick.net",
        "teasernet.com",
        "actionteaser.ru",
        "trafmag.com",
        "market-place.su",
        "octoclick.com",
        "adskeeper.com",
        "adskeeper.co.uk",
        "clickstar.me",
        "dao.ad",
        "daopush.com",
        "bidvol.com",
        "advarkads.com",
        "etarg.ru",
        "luxup.ru",
        "recreativ.ru",
        "mediavenus.com",
        "digitaltarget.ru",
        "admixer.net",
        "admixer.co.kr",
        "franecki.net",
        "al-ad.com",
        "al-ad.net",
        "bidgear.com",
        "rtbsystem.com",
        "moatads.com",
        "doubleverify.com",
        "adlooxtracking.com",
    ]

    private nonisolated static let yandexThirdPartyAdDomains: [String] = [
        "an.yandex.ru",
        "yabs.yandex.ru",
        "yandexadexchange.net",
        "ads.adfox.ru",
        "adfox.ru",
        "banners.adfox.ru",
        "bs.yandex.ru",
        "awaps.yandex.ru",
        "awaps.yandex.net",
    ]

    private nonisolated static let popAndRedirectAdDomains: [String] = [
        "popads.net",
        "popcash.net",
        "propellerads.com",
        "adsterra.com",
        "highperformanceformat.com",
        "exoclick.com",
        "exosrv.com",
        "juicyads.com",
        "trafficjunky.com",
        "admaven.com",
        "hilltopads.net",
        "clickadu.com",
        "onclickalgo.com",
        "monetag.com",
        "galaksion.com",
        "richads.com",
        "evadav.com",
        "pushground.com",
        "adcash.com",
        "ero-advertising.com",
        "inmobi.com",
        "smaato.net",
        "applovin.com",
        "unityads.unity3d.com",
        "adspyglass.com",
        "trafficstars.com",
        "exdynsrv.com",
        "realsrv.com",
        "tsyndicate.com",
        "onclickmax.com",
        "onclickperformance.com",
        "onclkds.com",
        "propush.me",
        "pushub.net",
        "acint.net",
        "alcmpn.com",
    ]

    private nonisolated static let thirdPartyTrackerDomains: [String] = [
        "google-analytics.com",
        "googletagmanager.com",
        "stats.g.doubleclick.net",
        "scorecardresearch.com",
        "quantserve.com",
        "chartbeat.com",
        "chartbeat.net",
        "hotjar.com",
        "hotjar.io",
        "fullstory.com",
        "mouseflow.com",
        "crazyegg.com",
        "clarity.ms",
        "mixpanel.com",
        "amplitude.com",
        "segment.io",
        "segment.com",
        "branch.io",
        "adjust.com",
        "appsflyer.com",
        "kochava.com",
        "braze.com",
        "onesignal.com",
        "newrelic.com",
        "nr-data.net",
        "heapanalytics.com",
        "rlcdn.com",
        "demdex.net",
        "krxd.net",
        "bluekai.com",
        "pixel.facebook.com",
        "analytics.tiktok.com",
        "sc-static.net",
        "ads-twitter.com",
        "static.ads-twitter.com",
        "snap.licdn.com",
        "ct.pinterest.com",
        "top-fwz1.mail.ru",
        "counter.rambler.ru",
        "counter.yadro.ru",
    ]

    private nonisolated static let thirdPartyTrackerPathURLs: [(host: String, path: String)] = [
        ("connect.facebook.net", "/signals"),
        ("mc.yandex.ru", "/metrika"),
        ("mc.yandex.ru", "/watch"),
        ("vk.com", "/rtrg"),
    ]

    private nonisolated static func escapeHost(_ domain: String) -> String {
        domain.replacingOccurrences(of: ".", with: "\\.")
    }

    private nonisolated static func hostURLFilter(_ domain: String) -> String {
        // Strict WebKit Content Blocker regex: NO `|` disjunctions.
        // WebKit canonicalizes every HTTP/HTTPS URL to include at least a trailing `/` after host.
        "^https?://([^:/]+\\.)?\(escapeHost(domain))[:/?#]"
    }

    private nonisolated static func hostPathURLFilter(_ domain: String, path: String) -> String {
        "^https?://([^:/]+\\.)?\(escapeHost(domain))\(path)"
    }

    private nonisolated static func makeBlockRule(
        urlFilter: String,
        loadType: [String]? = nil,
        resourceType: [String]? = nil,
        ifDomain: [String]? = nil,
        unlessDomain: [String]? = nil
    ) -> [String: Any] {
        var trigger: [String: Any] = ["url-filter": urlFilter]
        if let loadType { trigger["load-type"] = loadType }
        if let resourceType { trigger["resource-type"] = resourceType }
        if let ifDomain { trigger["if-domain"] = ifDomain }
        if let unlessDomain { trigger["unless-domain"] = unlessDomain }
        return [
            "trigger": trigger,
            "action": ["type": "block"],
        ]
    }

    /// Native WebKit Content Blocker JSON (`WKContentRuleList`).
    /// Generated deterministically with one domain/pattern per rule — strictly adhering to
    /// WebKit's ASCII DFA regex subset (zero `|` disjunctions, zero `(?:)`, zero `\d`/`\w`,
    /// never mixing `if-domain` and `unless-domain`).
    nonisolated static let adBlockRulesJSON: String = {
        var rules: [[String: Any]] = []
        rules.reserveCapacity(260)

        for domain in thirdPartyAdDomains {
            rules.append(makeBlockRule(
                urlFilter: hostURLFilter(domain),
                loadType: ["third-party"],
                unlessDomain: loopbackUnlessDomains
            ))
        }

        for domain in yandexThirdPartyAdDomains {
            rules.append(makeBlockRule(
                urlFilter: hostURLFilter(domain),
                loadType: ["third-party"],
                unlessDomain: yandexUnlessDomains
            ))
        }

        for domain in popAndRedirectAdDomains {
            rules.append(makeBlockRule(
                urlFilter: hostURLFilter(domain),
                unlessDomain: loopbackUnlessDomains
            ))
        }

        // Yandex AdFox player script
        rules.append(makeBlockRule(
            urlFilter: "^https?://yastatic\\.net/pcode/adfox/",
            loadType: ["third-party"],
            unlessDomain: loopbackUnlessDomains
        ))

        // Video VAST / VPAID / preroll / midroll / postroll / pauseroll rules (zero `|` disjunctions)
        let vastURLFilters = [
            "^https?://[^/]+/.*[/?&#._-]vast[/?&#._-]",
            "^https?://[^/]+/.*[/?&#._-]vast$",
            "^https?://[^/]+/.*vpaid",
            "^https?://[^/]+/.*preroll",
            "^https?://[^/]+/.*midroll",
            "^https?://[^/]+/.*postroll",
            "^https?://[^/]+/.*pauseroll",
        ]
        let thirdPartyVastUnless = ["*127.0.0.1", "*localhost", "*youtube.com", "*youtube-nocookie.com"]
        for filter in vastURLFilters {
            rules.append(makeBlockRule(
                urlFilter: filter,
                loadType: ["third-party"],
                unlessDomain: thirdPartyVastUnless
            ))
            rules.append(makeBlockRule(
                urlFilter: filter,
                ifDomain: streamingIfDomains
            ))
        }

        // Analytics / telemetry trackers
        let trackerResources = ["script", "image", "raw"]
        for domain in thirdPartyTrackerDomains {
            rules.append(makeBlockRule(
                urlFilter: hostURLFilter(domain),
                loadType: ["third-party"],
                resourceType: trackerResources
            ))
        }
        for entry in thirdPartyTrackerPathURLs {
            rules.append(makeBlockRule(
                urlFilter: hostPathURLFilter(entry.host, path: entry.path),
                loadType: ["third-party"],
                resourceType: trackerResources
            ))
        }

        // YouTube ad endpoints (first-party + embed iframes)
        let youtubeIfDomains = ["*youtube.com", "*youtube-nocookie.com"]
        let youtubeAdPaths = [
            "/api/stats/ads",
            "/api/stats/atr",
            "/pagead/",
            "/ptracking",
            "/get_midroll_info",
            "/pcs/activeview",
        ]
        for host in ["youtube.com", "youtube-nocookie.com"] {
            for path in youtubeAdPaths {
                rules.append(makeBlockRule(
                    urlFilter: hostPathURLFilter(host, path: path),
                    ifDomain: youtubeIfDomains
                ))
            }
        }
        for param in ["oad=", "adformat="] {
            rules.append(makeBlockRule(
                urlFilter: "^https?://([^:/]+\\.)?googlevideo\\.com/videoplayback.*[?&]\(param)",
                ifDomain: youtubeIfDomains
            ))
        }
        for ytAdHost in [
            "googleads.g.doubleclick.net",
            "static.doubleclick.net",
            "ad.doubleclick.net",
            "pagead2.googlesyndication.com",
            "tpc.googlesyndication.com",
        ] {
            rules.append(makeBlockRule(
                urlFilter: "^https?://\(escapeHost(ytAdHost))/",
                ifDomain: youtubeIfDomains
            ))
        }

        // Cosmetic ad hiding rules
        rules.append([
            "trigger": [
                "url-filter": ".*",
                "unless-domain": loopbackUnlessDomains,
            ],
            "action": [
                "type": "css-display-none",
                "selector": "ins.adsbygoogle, .adsbygoogle, [id^='div-gpt-ad-'], [id^='google_ads_iframe'], [id^='yandex_rtb_'], [class^='yandex_rtb_'], [id^='adfox_'], .ya-partner, .taboola-widget, #taboola-below-article-thumbnails, .OUTBRAIN, .mgbox, .mgid-widget, [data-ad-slot], [data-google-query-id]",
            ],
        ])
        rules.append([
            "trigger": [
                "url-filter": ".*",
                "if-domain": youtubeIfDomains,
            ],
            "action": [
                "type": "css-display-none",
                "selector": "ytm-promoted-sparkles-web-renderer, ytm-promoted-video-renderer, ytm-companion-slot, ytm-companion-ad-renderer, ytm-statement-banner-renderer, ytm-mealbar-promo-renderer, ytm-ad-slot-renderer, ytm-in-feed-ad-layout-renderer, ytm-promoted-sparkles-text-search-renderer, ytm-brand-video-shelf-renderer, ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer, ytd-display-ad-renderer, ytd-companion-slot-renderer, ytd-action-companion-ad-renderer, ytd-banner-promo-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-video-renderer, ad-slot-renderer, .ytp-ad-overlay-container, .ytp-ad-text-overlay, .ytp-ad-message-container, .ytp-ad-player-overlay, .ytp-ad-action-interstitial, .ytp-ad-module, #player-ads, #masthead-ad, ad-badge-view-model",
            ],
        ])

        guard let data = try? JSONSerialization.data(withJSONObject: rules, options: []),
              let json = String(data: data, encoding: .utf8) else {
            return "[]"
        }
        return json
    }()
}
