import Foundation

/// Detects importable music links (Spotify, Yandex Music, YouTube) in any browser tab
/// so the omnibar can display the "+ В Синк" one-tap extension button.
enum MusicLinkDetector {
    static func detect(url: URL?) -> DetectedMusicLink? {
        guard let url, let host = url.host?.lowercased() else { return nil }
        let path = url.path.lowercased()

        // Spotify: track, playlist, album
        if host == "open.spotify.com" || host.hasSuffix(".spotify.com") {
            if path.contains("/playlist/") {
                return DetectedMusicLink(url: url, platform: .spotify, kindLabel: "Плейлист Spotify")
            }
            if path.contains("/track/") {
                return DetectedMusicLink(url: url, platform: .spotify, kindLabel: "Трек Spotify")
            }
            if path.contains("/album/") {
                return DetectedMusicLink(url: url, platform: .spotify, kindLabel: "Альбом Spotify")
            }
        }

        // Yandex Music: playlists, albums, tracks
        if host == "music.yandex.ru" || host == "music.yandex.by" || host == "music.yandex.com" {
            if path.contains("/playlists/") {
                return DetectedMusicLink(url: url, platform: .yandex, kindLabel: "Плейлист Яндекс")
            }
            if path.contains("/track/") {
                return DetectedMusicLink(url: url, platform: .yandex, kindLabel: "Трек Яндекс")
            }
            if path.contains("/album/") {
                return DetectedMusicLink(url: url, platform: .yandex, kindLabel: "Альбом Яндекс")
            }
        }

        // YouTube / YouTube Music: watch or playlist (exclude embed iframes)
        if host.contains("youtube.com") || host == "youtu.be" {
            if host == "youtu.be" && path.count > 1 {
                return DetectedMusicLink(url: url, platform: .youtube, kindLabel: "Видео YouTube")
            }
            if path.hasPrefix("/playlist") && (url.query?.contains("list=") == true) {
                return DetectedMusicLink(url: url, platform: .youtube, kindLabel: "Плейлист YouTube")
            }
            if path.hasPrefix("/watch") && (url.query?.contains("v=") == true) {
                return DetectedMusicLink(url: url, platform: .youtube, kindLabel: "Трек YouTube")
            }
        }

        return nil
    }
}
