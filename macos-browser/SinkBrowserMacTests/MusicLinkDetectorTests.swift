import XCTest
@testable import SinkBrowserMac

final class MusicLinkDetectorTests: XCTestCase {
    func testDetectsSpotifyPlaylistAndTrack() {
        let playlist = URL(string: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc")!
        let detectedPl = MusicLinkDetector.detect(url: playlist)
        XCTAssertEqual(detectedPl?.platform, .spotify)
        XCTAssertEqual(detectedPl?.kindLabel, "Плейлист Spotify")

        let track = URL(string: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT")!
        XCTAssertEqual(MusicLinkDetector.detect(url: track)?.platform, .spotify)
    }

    func testDetectsYandexMusic() {
        let url = URL(string: "https://music.yandex.ru/users/yamusic-daily/playlists/123456")!
        let detected = MusicLinkDetector.detect(url: url)
        XCTAssertEqual(detected?.platform, .yandex)
        XCTAssertEqual(detected?.kindLabel, "Плейлист Яндекс")
    }

    func testDetectsYouTubeWatchAndPlaylist() {
        let watch = URL(string: "https://www.youtube.com/watch?v=M7lc1UVf-VE")!
        XCTAssertEqual(MusicLinkDetector.detect(url: watch)?.platform, .youtube)

        let short = URL(string: "https://youtu.be/M7lc1UVf-VE")!
        XCTAssertEqual(MusicLinkDetector.detect(url: short)?.platform, .youtube)

        let playlist = URL(string: "https://music.youtube.com/playlist?list=PL12345")!
        XCTAssertEqual(MusicLinkDetector.detect(url: playlist)?.kindLabel, "Плейлист YouTube")
    }

    func testIgnoresRegularWebPages() {
        XCTAssertNil(MusicLinkDetector.detect(url: URL(string: "https://habr.com/ru/articles/123/")!))
        XCTAssertNil(MusicLinkDetector.detect(url: URL(string: "https://sink.apps.grok.bot/library")!))
        XCTAssertNil(MusicLinkDetector.detect(url: URL(string: "https://www.youtube.com/")!))
    }
}
