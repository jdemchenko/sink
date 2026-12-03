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

/// Bridges browser & Sink media playback with iOS Lock Screen / Control Center (`MPRemoteCommandCenter`
/// + `MPNowPlayingInfoCenter`) while respecting `WKWebView`'s `com.apple.WebKit.GPU` audio pipeline.
///
/// Key iOS invariants:
/// - Calls `UIApplication.shared.beginReceivingRemoteControlEvents()` and registers native
///   `MPRemoteCommandCenter` targets (`nextTrack`, `previousTrack`, `play`, `pause`, `togglePlayPause`,
///   `changePlaybackPosition`) while keeping `skipForward`/`skipBackward` disabled. This guarantees
///   `mediaremoted` routes Lock Screen Next/Prev to Sink Browser instead of falling back to another
///   music app (e.g. Yandex Music) during screen lock or YouTube track-load transitions.
/// - NEVER calls `AVAudioSession.sharedInstance().setActive(true)` here (avoiding WebKit GPU
///   preemption / unlock auto-pause).
/// - Deduplicates remote actions within a short window so if both native `MPRemoteCommandCenter`
///   and WebKit `navigator.mediaSession` fire from the same Lock Screen tap, only one skip runs.
@MainActor
final class NowPlayingBridge: NSObject, ObservableObject, WKScriptMessageHandler {
    @Published private(set) var latestMedia: ActiveMediaTelemetry?
    @Published private(set) var activeWebViewID: ObjectIdentifier?

    weak var activeWebView: WKWebView?

    var onWebViewMediaStateChanged: ((WKWebView, Bool) -> Void)?
    var onRemotePlay: (() -> Void)?
    var onRemotePause: (() -> Void)?
    var onRemoteTogglePlayPause: (() -> Void)?
    var onRemoteNextTrack: (() -> Void)?
    var onRemotePreviousTrack: (() -> Void)?
    var onRemoteSeek: ((Double) -> Void)?
    var onJSRemoteCommand: ((String, WKWebView?) -> Void)?

    private var remoteCommandsInstalled = false
    private var lastRemoteCommandDates: [String: Date] = [:]
    private var artworkCache: [URL: UIImage] = [:]
    private var currentArtworkURL: URL?
    private var currentArtworkImage: UIImage?
    private var lastNowPlayingSignature: String = ""

    override init() {
        super.init()
        UIApplication.shared.beginReceivingRemoteControlEvents()
        installRemoteCommands()
    }

    /// Returns `true` if this remote command has not already been handled within `window` seconds.
    func shouldAcceptRemoteCommand(_ key: String, window: TimeInterval = 0.65) -> Bool {
        let now = Date()
        if let last = lastRemoteCommandDates[key], now.timeIntervalSince(last) < window {
            return false
        }
        lastRemoteCommandDates[key] = now
        return true
    }

    func markRemoteCommandHandled(_ key: String) {
        lastRemoteCommandDates[key] = Date()
    }

    private func installRemoteCommands() {
        guard !remoteCommandsInstalled else { return }
        remoteCommandsInstalled = true

        let center = MPRemoteCommandCenter.shared()

        // Never let iOS turn Lock Screen side controls into ±10s skip buttons.
        center.skipForwardCommand.isEnabled = false
        center.skipBackwardCommand.isEnabled = false

        center.playCommand.isEnabled = true
        center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.shouldAcceptRemoteCommand("play") else { return }
                if let onPlay = self.onRemotePlay {
                    onPlay()
                } else {
                    self.sendCommandToActiveWebView("userPlay()")
                }
            }
            return .success
        }

        center.pauseCommand.isEnabled = true
        center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.shouldAcceptRemoteCommand("pause") else { return }
                if let onPause = self.onRemotePause {
                    onPause()
                } else {
                    self.sendCommandToActiveWebView("userPause()")
                }
            }
            return .success
        }

        center.togglePlayPauseCommand.isEnabled = true
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.shouldAcceptRemoteCommand("toggle") else { return }
                if let onToggle = self.onRemoteTogglePlayPause {
                    onToggle()
                } else {
                    self.sendCommandToActiveWebView("userTogglePlay()")
                }
            }
            return .success
        }

        center.nextTrackCommand.isEnabled = true
        center.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.shouldAcceptRemoteCommand("next") else { return }
                if let onNext = self.onRemoteNextTrack {
                    onNext()
                } else {
                    self.sendCommandToActiveWebView("nextTrack()")
                }
            }
            return .success
        }

        center.previousTrackCommand.isEnabled = true
        center.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.shouldAcceptRemoteCommand("prev") else { return }
                if let onPrev = self.onRemotePreviousTrack {
                    onPrev()
                } else {
                    self.sendCommandToActiveWebView("prevTrack()")
                }
            }
            return .success
        }

        center.changePlaybackPositionCommand.isEnabled = true
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            let targetSec = posEvent.positionTime
            Task { @MainActor [weak self] in
                guard let self else { return }
                if let onSeek = self.onRemoteSeek {
                    onSeek(targetSec)
                } else {
                    self.sendCommandToActiveWebView("userSeek(\(targetSec))")
                }
            }
            return .success
        }
    }

    /// Re-asserts track-switch remote command availability (WebKit's internal `RemoteCommandListener`
    /// can temporarily toggle `nextTrackCommand.isEnabled = false` while a `<video>` reloads).
    func ensureTrackSwitchCommandsEnabled() {
        let center = MPRemoteCommandCenter.shared()
        if center.skipForwardCommand.isEnabled { center.skipForwardCommand.isEnabled = false }
        if center.skipBackwardCommand.isEnabled { center.skipBackwardCommand.isEnabled = false }
        if !center.nextTrackCommand.isEnabled { center.nextTrackCommand.isEnabled = true }
        if !center.previousTrackCommand.isEnabled { center.previousTrackCommand.isEnabled = true }
        if !center.playCommand.isEnabled { center.playCommand.isEnabled = true }
        if !center.pauseCommand.isEnabled { center.pauseCommand.isEnabled = true }
        if !center.togglePlayPauseCommand.isEnabled { center.togglePlayPauseCommand.isEnabled = true }
        if !center.changePlaybackPositionCommand.isEnabled { center.changePlaybackPositionCommand.isEnabled = true }
    }

    /// Publishes Sink's current track metadata to `MPNowPlayingInfoCenter` without touching `AVAudioSession`,
    /// keeping Lock Screen ownership anchored to Sink Browser across track switches and lock transitions.
    func updateSinkNowPlaying(
        title: String,
        artist: String,
        album: String = "Синк",
        artworkURL: URL?,
        isPlaying: Bool,
        currentTime: Double,
        duration: Double,
        enabled: Bool,
        force: Bool = false
    ) {
        guard enabled else {
            if !lastNowPlayingSignature.isEmpty {
                clearNowPlaying()
            }
            return
        }

        ensureTrackSwitchCommandsEnabled()

        let safeTitle = title.isEmpty ? "Синк" : title
        let roundedPos = Int(max(0, currentTime).rounded())
        let roundedDur = Int(max(0, duration).rounded())
        let sig = "\(safeTitle)|\(artist)|\(album)|\(artworkURL?.absoluteString ?? "")|\(isPlaying)|\(roundedDur)"
        // Only write on track/state/duration changes or explicit force/seek (avoids 2Hz IPC churn).
        if !force && sig == lastNowPlayingSignature {
            return
        }
        lastNowPlayingSignature = sig

        var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyTitle] = safeTitle
        info[MPMediaItemPropertyArtist] = artist
        info[MPMediaItemPropertyAlbumTitle] = album
        if duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = max(0, Double(roundedPos))
        info[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? 1.0 : 0.0

        if let artworkURL, let cached = artworkCache[artworkURL] {
            currentArtworkURL = artworkURL
            currentArtworkImage = cached
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: cached.size) { _ in cached }
        } else if let artworkImage = currentArtworkImage, currentArtworkURL == artworkURL {
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: artworkImage.size) { _ in artworkImage }
        }

        MPNowPlayingInfoCenter.default().nowPlayingInfo = info

        if let artworkURL, artworkURL != currentArtworkURL {
            fetchArtworkIfNeeded(url: artworkURL)
        }
    }

    func clearNowPlaying() {
        lastNowPlayingSignature = ""
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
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
                if self.artworkCache.count >= 24 {
                    self.artworkCache.removeAll()
                }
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

    func sendCommandToActiveWebView(_ call: String) {
        guard let webView = activeWebView else { return }
        let js = "window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.\(call);"
        webView.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    // MARK: - WKScriptMessageHandler
    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == MediaBackgroundingEngine.mediaBridgeHandlerName,
              let dict = message.body as? [String: Any],
              let msgType = dict["type"] as? String
        else { return }

        if msgType == "remoteCommandHandled", let command = dict["command"] as? String {
            Task { @MainActor [weak self] in
                self?.markRemoteCommandHandled(command)
            }
            return
        }

        if msgType == "remoteCommand", let command = dict["command"] as? String {
            let senderWebView = message.webView
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.onJSRemoteCommand?(command, senderWebView)
            }
            return
        }

        guard msgType == "mediaState" else { return }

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
                    self.ensureTrackSwitchCommandsEnabled()
                }
            }

            self.latestMedia = ActiveMediaTelemetry(
                title: title,
                artist: artist,
                artworkURL: URL(string: artworkURLString),
                isPlaying: isPlaying,
                currentTime: currentTime,
                duration: duration,
                playbackRate: playbackRate,
                sourceURL: URL(string: sourceURLString)
            )
        }
    }
}
