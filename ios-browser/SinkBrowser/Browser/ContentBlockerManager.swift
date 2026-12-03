import Foundation
import WebKit

/// Compiles and caches a native WebKit Content Rule List (`WKContentRuleList`)
/// to block common analytics trackers and ad-tech scripts without breaking YouTube or Sink playback.
@MainActor
final class ContentBlockerManager {
    private static let ruleListID = "bot.grok.sink.browser.trackers.v3"
    private(set) var compiledRuleList: WKContentRuleList?

    func prepareRuleListIfNeeded() async -> WKContentRuleList? {
        if let compiledRuleList { return compiledRuleList }
        guard let store = WKContentRuleListStore.default() else { return nil }

        if let existing = try? await store.contentRuleList(forIdentifier: Self.ruleListID) {
            self.compiledRuleList = existing
            return existing
        }

        do {
            let compiled = try await store.compileContentRuleList(
                forIdentifier: Self.ruleListID,
                encodedContentRuleList: Self.trackerRulesJSON
            )
            self.compiledRuleList = compiled
            return compiled
        } catch {
            print("[ContentBlockerManager] Rule compile failed: \(error)")
            return nil
        }
    }

    /// Note: YouTube & Sink domains are excluded from ad-network blocking so YouTube's player
    /// initialization never stalls on blocked ad-script promises; third-party analytics remain blocked.
    private static let trackerRulesJSON = """
    [
      {
        "trigger": {
          "url-filter": ".*(doubleclick\\\\.net|googlesyndication\\\\.com|adservice\\\\.google\\\\.|taboola\\\\.com|outbrain\\\\.com).*",
          "load-type": ["third-party"],
          "unless-domain": ["*youtube.com", "*youtu.be", "*youtube-nocookie.com", "*127.0.0.1", "*localhost"]
        },
        "action": {
          "type": "block"
        }
      },
      {
        "trigger": {
          "url-filter": ".*(google-analytics\\\\.com|googletagmanager\\\\.com|mc\\\\.yandex\\\\.ru/metrika|an\\\\.yandex\\\\.ru/system|connect\\\\.facebook\\\\.net/signals|scorecardresearch\\\\.com|hotjar\\\\.com|fullstory\\\\.com|mixpanel\\\\.com|amplitude\\\\.com|segment\\\\.io).*",
          "load-type": ["third-party"],
          "resource-type": ["script"]
        },
        "action": {
          "type": "block"
        }
      }
    ]
    """
}
