import Foundation
import MediaPlayer
import UIKit
import WebKit

struct ActiveMediaTelemetry: Equatable {
    var title: String
    var artist: String
    var artworkURL: URL?
    var isPlaying: Bool
    var currentTime: Double
    var duration: Double
    var playbackRate: Double
    var sourceURL: URL?
}

/// Bridges browser & Sink media playback to iOS Lock Screen / Control Center
/// (`MPNowPlayingInfoCenter` + `MPRemoteCommandCenter`).
@MainActor
final class NowPlayingBridge: NSObject, ObservableObject, WKScriptMessageHandler {
    @Published private(set) var latestMedia: ActiveMediaTelemetry?
    @Published private(set) var activeWebViewID: ObjectIdentifier?

    weak var activeWebView: WKWebView?

    var onRemotePlay: (() -> Void)?
    var onRemotePause: (() -> Void)?
    var onRemoteTogglePlayPause: (() -> Void)?
    var onRemoteNextTrack: (() -> Void)?
    var onRemotePreviousTrack: (() -> Void)?
    var onRemoteSeek: ((Double) -> Void)?
    var onWebViewMediaStateChanged: ((WKWebView, Bool) -> Void)?

    private var artworkCache: [URL: UIImage] = [:]
    private var currentArtworkURL: URL?
    private var currentArtworkImage: UIImage?
    private var remoteCommandsInstalled = false

    override init() {
        super.init()
        installRemoteCommands()
        wireAudioSessionCallbacks()
    }

    private func wireAudioSessionCallbacks() {
        AudioSessionManager.shared.onShouldPauseForRouteChange = { [weak self] in
            self?.sendUserPauseToActiveWebView()
            self?.onRemotePause?()
        }
        AudioSessionManager.shared.onInterruptionBegan = { [weak self] in
            self?.sendUserPauseToActiveWebView()
        }
        AudioSessionManager.shared.onInterruptionEndedShouldResume = { [weak self] in
            self?.onRemotePlay?()
        }
    }

    private func installRemoteCommands() {
        guard !remoteCommandsInstalled else { return }
        remoteCommandsInstalled = true

        let center = MPRemoteCommandCenter.shared()

        center.playCommand.isEnabled = true
        center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                AudioSessionManager.shared.activatePlaybackSession()
                if let onPlay = self?.onRemotePlay {
                    onPlay()
                } else {
                    self?.sendCommandToActiveWebView("userPlay()")
                }
            }
            return .success
        }

        center.pauseCommand.isEnabled = true
        center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                self?.sendUserPauseToActiveWebView()
                self?.onRemotePause?()
            }
            return .success
        }

        center.togglePlayPauseCommand.isEnabled = true
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                if let onToggle = self?.onRemoteTogglePlayPause {
                    onToggle()
                } else {
                    self?.sendCommandToActiveWebView("userTogglePlay()")
                }
            }
            return .success
        }

        center.nextTrackCommand.isEnabled = true
        center.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                self?.onRemoteNextTrack?()
            }
            return .success
        }

        center.previousTrackCommand.isEnabled = true
        center.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                self?.onRemotePreviousTrack?()
            }
            return .success
        }

        center.changePlaybackPositionCommand.isEnabled = true
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            let targetSec = posEvent.positionTime
            Task { @MainActor in
                if let onSeek = self?.onRemoteSeek {
                    onSeek(targetSec)
                } else {
                    self?.sendCommandToActiveWebView("userSeek(\(targetSec))")
                }
            }
            return .success
        }
    }

    func updateNowPlaying(
        title: String,
        artist: String,
        album: String = "Синк Браузер",
        artworkURL: URL?,
        isPlaying: Bool,
        currentTime: Double,
        duration: Double,
        playbackRate: Double = 1.0
    ) {
        if isPlaying {
            AudioSessionManager.shared.activatePlaybackSession()
        }

        var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyTitle] = title.isEmpty ? "Синк Браузер" : title
        info[MPMediaItemPropertyArtist] = artist
        info[MPMediaItemPropertyAlbumTitle] = album
        if duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = max(0, currentTime)
        info[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? playbackRate : 0.0

        if let artworkImage = currentArtworkImage, currentArtworkURL == artworkURL {
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: artworkImage.size) { _ in artworkImage }
        }

        MPNowPlayingInfoCenter.default().nowPlayingInfo = info

        if let artworkURL, artworkURL != currentArtworkURL {
            fetchArtworkIfNeeded(url: artworkURL)
        }
    }

    func clearNowPlaying() {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        latestMedia = nil
    }

    private func fetchArtworkIfNeeded(url: URL) {
        currentArtworkURL = url
        if let cached = artworkCache[url] {
            currentArtworkImage = cached
            applyArtworkToNowPlaying(cached)
            return
        }

        Task.detached(priority: .utility) { [weak self] in
            guard let (data, _) = try? await URLSession.shared.data(from: url),
                  let image = UIImage(data: data) else { return }
            await MainActor.run {
                guard let self else { return }
                self.artworkCache[url] = image
                if self.currentArtworkURL == url {
                    self.currentArtworkImage = image
                    self.applyArtworkToNowPlaying(image)
                }
            }
        }
    }

    private func applyArtworkToNowPlaying(_ image: UIImage) {
        var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func sendUserPauseToActiveWebView() {
        sendCommandToActiveWebView("userPause()")
    }

    private func sendCommandToActiveWebView(_ call: String) {
        guard let webView = activeWebView else { return }
        let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.\(call);"
        webView.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    // MARK: - WKScriptMessageHandler
    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == MediaBackgroundingEngine.mediaBridgeHandlerName,
              let dict = message.body as? [String: Any],
              (dict["type"] as? String) == "mediaState"
        else { return }

        let title = dict["title"] as? String ?? ""
        let artist = dict["artist"] as? String ?? ""
        let artworkURLString = dict["artworkUrl"] as? String ?? ""
        let sourceURLString = dict["url"] as? String ?? ""
        let isPlaying = dict["isPlaying"] as? Bool ?? false
        let currentTime = dict["currentTime"] as? Double ?? 0
        let duration = dict["duration"] as? Double ?? 0
        let playbackRate = dict["playbackRate"] as? Double ?? 1.0
        let senderWebView = message.webView

        Task { @MainActor in
            if let senderWebView {
                self.onWebViewMediaStateChanged?(senderWebView, isPlaying)
                if isPlaying {
                    self.activeWebView = senderWebView
                    self.activeWebViewID = ObjectIdentifier(senderWebView)
                }
            }

            let telemetry = ActiveMediaTelemetry(
                title: title,
                artist: artist,
                artworkURL: URL(string: artworkURLString),
                isPlaying: isPlaying,
                currentTime: currentTime,
                duration: duration,
                playbackRate: playbackRate,
                sourceURL: URL(string: sourceURLString)
            )
            self.latestMedia = telemetry

            // Only overwrite Now Playing from generic web pages if it's not a raw YouTube iframe
            // inside Sink (SinkExtensionController provides richer track metadata).
            let host = telemetry.sourceURL?.host?.lowercased() ?? ""
            let isYouTubeEmbed = host.contains("youtube-nocookie.com") || telemetry.sourceURL?.path.contains("/embed/") == true
            if !isYouTubeEmbed {
                self.updateNowPlaying(
                    title: title,
                    artist: artist,
                    artworkURL: telemetry.artworkURL,
                    isPlaying: isPlaying,
                    currentTime: currentTime,
                    duration: duration,
                    playbackRate: playbackRate
                )
            } else if isPlaying {
                AudioSessionManager.shared.activatePlaybackSession()
            }
        }
    }
}
