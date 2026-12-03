import XCTest
@testable import SinkBrowserMac

final class HTTPSUpgradePolicyTests: XCTestCase {
    func testUpgradesHTTPToHTTPSWhenEnabled() {
        let policy = HTTPSUpgradePolicy()
        let httpURL = URL(string: "http://example.com/news")!
        let upgraded = policy.shouldUpgradeToHTTPS(httpURL, httpsFirstEnabled: true)
        XCTAssertEqual(upgraded?.absoluteString, "https://example.com/news")
    }

    func testSkipsLocalhostAndDowngradedHosts() {
        let policy = HTTPSUpgradePolicy()
        XCTAssertNil(policy.shouldUpgradeToHTTPS(URL(string: "http://localhost:5173")!, httpsFirstEnabled: true))
        XCTAssertNil(policy.shouldUpgradeToHTTPS(URL(string: "http://127.0.0.1:8080")!, httpsFirstEnabled: true))

        policy.markHostDowngraded("legacy.example.org")
        XCTAssertNil(policy.shouldUpgradeToHTTPS(URL(string: "http://legacy.example.org")!, httpsFirstEnabled: true))
    }

    func testResolvesDomainVersusSearchQuery() {
        let policy = HTTPSUpgradePolicy()
        let direct = policy.resolveInput("youtube.com/watch?v=abc", searchEngine: .yandex, httpsFirstEnabled: true)
        XCTAssertEqual(direct?.absoluteString, "https://youtube.com/watch?v=abc")

        let search = policy.resolveInput("синтезаторная музыка", searchEngine: .yandex, httpsFirstEnabled: true)
        XCTAssertEqual(search?.host, "ya.ru")
    }

    func testBlocksLegacyGrokRemoteHostsForLocalMigration() {
        XCTAssertTrue(BrowserSettings.isBlockedLegacyRemoteHost("https://sink.apps.grok.bot"))
        XCTAssertTrue(BrowserSettings.isBlockedLegacyRemoteHost("https://foo.apps.grok.bot/app/library"))
        XCTAssertTrue(BrowserSettings.isBlockedLegacyRemoteHost("https://sink.apps.cursor.sh"))
        XCTAssertTrue(BrowserSettings.isBlockedLegacyRemoteHost("https://cursor.com/app"))
        XCTAssertFalse(BrowserSettings.isBlockedLegacyRemoteHost("http://127.0.0.1:17821"))
        XCTAssertFalse(BrowserSettings.isBlockedLegacyRemoteHost("https://my-sink.example.com"))
    }
}
