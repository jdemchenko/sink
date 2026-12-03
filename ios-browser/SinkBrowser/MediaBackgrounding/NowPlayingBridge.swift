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

/// Authoritative iOS Lock Screen / Control Center / AirPods Now Playing controller.
///
/// Key iOS invariants:
/// - Pairs `MPRemoteCommandCenter.shared()` + `MPNowPlayingInfoCenter.default()` with
///   `AudioSessionManager.shared.claimPlaybackOwnership(...)` (an in-process silent PCM
///   `AVAudioPlayer` anchor on `.playback`), so `mediaremoted` treats `SinkBrowser` itself as the
///   active native audio owner and NEVER falls back to another app (e.g. Yandex Music) on Lock
///   Screen `Next`/`Prev` — even when WebKit pauses briefly on lock or swaps YouTube videos.
/// - Re-asserts `MPRemoteCommandCenter` enabled states and `MPNowPlayingInfoCenter` metadata after
///   background/lock transitions and WebKit `mediaState` bursts, defeating WebKit's internal
///   `RemoteCommandListenerIOS` whenever WebKit tries to disable `nextTrackCommand` or clear
///   `nowPlayingInfo`.
/// - Executes remote command callbacks synchronously on `MainActor` inside `MPRemoteCommand`
///   targets before returning `.success`, guaranteeing `UIBackgroundTask` acquisition before iOS
///   returns from the background remote-control IPC wake.
/// - Deduplicates remote actions within a short window so if both native `MPRemoteCommandCenter`
///   and WebKit `navigator.mediaSession` fire from the same Lock Screen tap, only one skip runs.
@MainActor
final class NowPlayingBridge: NSObject, ObservableObject, WKScriptMessageHandler {
    @Published private(set) var latestMedia: ActiveMediaTelemetry?
    @Published private(set) var activeWebViewID: ObjectIdentifier?

    weak var activeWebView: WKWebView?

    var onWebViewMediaStateChanged: ((WKWebView, Bool) -> Void)?
    var onWebViewMediaTelemetry: ((WKWebView, ActiveMediaTelemetry) -> Void)?
    var onRemotePlay: (() -> Void)?
    var onRemotePause: (() -> Void)?
    var onRemoteTogglePlayPause: (() -> Void)?
    var onRemoteNextTrack: (() -> Void)?
    var onRemotePreviousTrack: (() -> Void)?
    var onRemoteSeek: ((Double) -> Void)?
    var onJSRemoteCommand: ((String, WKWebView?) -> Void)?

    private struct AuthoritativeNowPlayingState {
        var title: String
        var artist: String
        var album: String
        var artworkURL: URL?
        var isPlaying: Bool
        var currentTime: Double
        var duration: Double
        var isSinkOwned: Bool
        var enabled: Bool
        var updatedAt: Date
    }

    private var remoteCommandsInstalled = false
    private var hasRegisteredRemoteControlEventsWithWindow = false
    private var lastRemoteCommandDates: [String: Date] = [:]
    private var artworkCache: [URL: UIImage] = [:]
    private var currentArtworkURL: URL?
    private var currentArtworkImage: UIImage?
    private var lastNowPlayingSignature: String = ""
    private var authoritativeState: AuthoritativeNowPlayingState?
    private var ownershipGuardTimer: Timer?
    private var scheduledReassertWorkItems: [DispatchWorkItem] = []

    override init() {
        super.init()
        installRemoteCommands()
        ensureRemoteControlRegistration()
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

    /// Ensures UIKit's remote-control responder chain is registered once a `UIWindow` exists
    /// (calling `beginReceivingRemoteControlEvents()` during `App.init()` before any `UIWindow`
    /// is attached can be ignored on iOS).
    func ensureRemoteControlRegistration() {
        let hasKeyWindow = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .contains(where: \.isKeyWindow)

        if !hasRegisteredRemoteControlEventsWithWindow || hasKeyWindow {
            UIApplication.shared.beginReceivingRemoteControlEvents()
            if hasKeyWindow {
                hasRegisteredRemoteControlEventsWithWindow = true
            }
        }
    }

    private nonisolated func runRemoteHandlerOnMainActor(_ work: @escaping @MainActor @Sendable () -> Void) {
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                work()
            }
        } else {
            Task { @MainActor in
                work()
            }
        }
    }

    private func installRemoteCommands() {
        guard !remoteCommandsInstalled else { return }
        remoteCommandsInstalled = true

        let center = MPRemoteCommandCenter.shared()

        // Never let iOS turn Lock Screen side controls into ±10s skip buttons.
        center.skipForwardCommand.isEnabled = false
        center.skipBackwardCommand.isEnabled = false
        center.seekForwardCommand.isEnabled = false
        center.seekBackwardCommand.isEnabled = false

        center.playCommand.isEnabled = true
        center.playCommand.addTarget { [weak self] _ in
            guard let self else { return .success }
            self.runRemoteHandlerOnMainActor {
                guard self.shouldAcceptRemoteCommand("play") else { return }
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
            guard let self else { return .success }
            self.runRemoteHandlerOnMainActor {
                guard self.shouldAcceptRemoteCommand("pause") else { return }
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
            guard let self else { return .success }
            self.runRemoteHandlerOnMainActor {
                guard self.shouldAcceptRemoteCommand("toggle") else { return }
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
            guard let self else { return .success }
            self.runRemoteHandlerOnMainActor {
                guard self.shouldAcceptRemoteCommand("next") else { return }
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
            guard let self else { return .success }
            self.runRemoteHandlerOnMainActor {
                guard self.shouldAcceptRemoteCommand("prev") else { return }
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
            guard let self else { return .success }
            let targetSec = posEvent.positionTime
            self.runRemoteHandlerOnMainActor {
                if let onSeek = self.onRemoteSeek {
                    onSeek(targetSec)
                } else {
                    self.sendCommandToActiveWebView("userSeek(\(targetSec))")
                }
            }
            return .success
        }
    }

    /// Re-asserts track-switch remote command availability (WebKit's internal `RemoteCommandListenerIOS`
    /// aggressively flips `nextTrackCommand.isEnabled = false` while a `<video>` locks, buffers, or reloads).
    func ensureTrackSwitchCommandsEnabled() {
        let center = MPRemoteCommandCenter.shared()
        if center.skipForwardCommand.isEnabled { center.skipForwardCommand.isEnabled = false }
        if center.skipBackwardCommand.isEnabled { center.skipBackwardCommand.isEnabled = false }
        if center.seekForwardCommand.isEnabled { center.seekForwardCommand.isEnabled = false }
        if center.seekBackwardCommand.isEnabled { center.seekBackwardCommand.isEnabled = false }
        if !center.nextTrackCommand.isEnabled { center.nextTrackCommand.isEnabled = true }
        if !center.previousTrackCommand.isEnabled { center.previousTrackCommand.isEnabled = true }
        if !center.playCommand.isEnabled { center.playCommand.isEnabled = true }
        if !center.pauseCommand.isEnabled { center.pauseCommand.isEnabled = true }
        if !center.togglePlayPauseCommand.isEnabled { center.togglePlayPauseCommand.isEnabled = true }
        if !center.changePlaybackPositionCommand.isEnabled { center.changePlaybackPositionCommand.isEnabled = true }
    }

    /// Publishes Sink's current track metadata to `MPNowPlayingInfoCenter` and claims native
    /// `AVAudioSession` + silent PCM anchor ownership while playing, preempting prior apps
    /// (such as Yandex Music) and keeping Lock Screen Next/Prev anchored to Sink.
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
        updateAuthoritativeNowPlaying(
            title: title.isEmpty ? "Синк" : title,
            artist: artist,
            album: album,
            artworkURL: artworkURL,
            isPlaying: isPlaying,
            currentTime: currentTime,
            duration: duration,
            isSinkOwned: true,
            enabled: enabled,
            force: force
        )
    }

    /// Publishes an active regular browser tab's media metadata (e.g. `m.youtube.com`) to
    /// `MPNowPlayingInfoCenter` and claims native playback ownership while playing.
    func updateBrowserTabNowPlaying(
        telemetry: ActiveMediaTelemetry,
        enabled: Bool,
        force: Bool = false
    ) {
        let fallbackTitle = telemetry.sourceURL?.host ?? "Sink Browser"
        let title = telemetry.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? fallbackTitle
            : telemetry.title
        let artist = telemetry.artist.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? (telemetry.sourceURL?.host ?? "Sink Browser")
            : telemetry.artist
        updateAuthoritativeNowPlaying(
            title: title,
            artist: artist,
            album: telemetry.sourceURL?.host ?? "Sink Browser",
            artworkURL: telemetry.artworkURL,
            isPlaying: telemetry.isPlaying,
            currentTime: telemetry.currentTime,
            duration: telemetry.duration,
            isSinkOwned: false,
            enabled: enabled,
            force: force
        )
    }

    private func updateAuthoritativeNowPlaying(
        title: String,
        artist: String,
        album: String,
        artworkURL: URL?,
        isPlaying: Bool,
        currentTime: Double,
        duration: Double,
        isSinkOwned: Bool,
        enabled: Bool,
        force: Bool
    ) {
        if !enabled {
            authoritativeState = nil
            stopOwnershipGuardTimer()
            if !lastNowPlayingSignature.isEmpty {
                lastNowPlayingSignature = ""
                MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            }
            if isPlaying {
                AudioSessionManager.shared.claimPlaybackOwnership(forceReactivate: force)
            } else {
                AudioSessionManager.shared.stopSilentAudioAnchor()
            }
            return
        }

        let previousWasPlaying = authoritativeState?.isPlaying == true
        let state = AuthoritativeNowPlayingState(
            title: title,
            artist: artist,
            album: album,
            artworkURL: artworkURL,
            isPlaying: isPlaying,
            currentTime: max(0, currentTime),
            duration: max(0, duration),
            isSinkOwned: isSinkOwned,
            enabled: enabled,
            updatedAt: Date()
        )
        authoritativeState = state

        ensureRemoteControlRegistration()
        ensureTrackSwitchCommandsEnabled()

        if isPlaying {
            // Claim AVAudioSession + silent PCM anchor whenever playback starts or switches track
            // so Yandex Music / prior players are immediately evicted from mediaremoted.
            AudioSessionManager.shared.claimPlaybackOwnership(forceReactivate: force || !previousWasPlaying)
            startOwnershipGuardTimer()
        } else {
            // Keep MPNowPlayingInfoCenter + MPRemoteCommandCenter + AVAudioSession alive when paused
            // so Lock Screen stays anchored to SinkBrowser; only stop the silent loop when paused.
            stopOwnershipGuardTimer()
            AudioSessionManager.shared.stopSilentAudioAnchor()
        }

        let roundedDur = Int(state.duration.rounded())
        let sig = "\(state.title)|\(state.artist)|\(state.album)|\(state.artworkURL?.absoluteString ?? "")|\(state.isPlaying)|\(roundedDur)|\(state.isSinkOwned)"
        let liveInfo = MPNowPlayingInfoCenter.default().nowPlayingInfo
        let liveTitle = liveInfo?[MPMediaItemPropertyTitle] as? String
        let liveRate = (liveInfo?[MPNowPlayingInfoPropertyPlaybackRate] as? NSNumber)?.doubleValue
        let expectedRate = state.isPlaying ? 1.0 : 0.0
        let driftedFromSystem = (liveInfo == nil) || (liveTitle != state.title) || (liveRate != expectedRate)

        if force || sig != lastNowPlayingSignature || driftedFromSystem {
            lastNowPlayingSignature = sig
            writeNowPlayingInfo(from: state)
            if isPlaying && (force || !previousWasPlaying) {
                // Counter WebKit's RemoteCommandListenerIOS writing its own Now Playing / disabling
                // nextTrackCommand ~100-500ms after a new <video> starts playing.
                scheduleOwnershipReasserts(delaysMs: [180, 650])
            }
        }

        if let artworkURL, artworkURL != currentArtworkURL {
            fetchArtworkIfNeeded(url: artworkURL)
        }
    }

    /// Re-asserts native Now Playing & remote-command ownership across screen lock / background
    /// transitions so WebKit GPU detach never causes `mediaremoted` to hand Lock Screen controls
    /// back to Yandex Music.
    func reassertNowPlayingOwnershipForBackground(isAnyMediaPlaying: Bool, isSinkQueueActive: Bool) {
        guard isAnyMediaPlaying || isSinkQueueActive || authoritativeState != nil else { return }

        ensureRemoteControlRegistration()
        ensureTrackSwitchCommandsEnabled()

        if isAnyMediaPlaying {
            AudioSessionManager.shared.claimPlaybackOwnership(forceReactivate: false)
            startOwnershipGuardTimer()
        }

        if let state = authoritativeState, state.enabled {
            writeNowPlayingInfo(from: state)
        }

        if isAnyMediaPlaying || isSinkQueueActive {
            scheduleOwnershipReasserts(delaysMs: [150, 550, 1400])
        }
    }

    /// Schedules short post-transition re-assertions so if WebKit overwrites `MPNowPlayingInfoCenter`
    /// or disables `nextTrackCommand` right after a video loads or locks, `SinkBrowser` wins last-write.
    func scheduleOwnershipReasserts(delaysMs: [Int]) {
        cancelScheduledReasserts()
        for delayMs in delaysMs {
            let item = DispatchWorkItem { [weak self] in
                Task { @MainActor [weak self] in
                    self?.reassertOwnershipIfNeeded()
                }
            }
            scheduledReassertWorkItems.append(item)
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(delayMs), execute: item)
        }
    }

    /// Called ONLY on explicit user Stop (clearing Sink playback completely).
    /// Never called on Pause, screen lock, or `didEnterBackground`.
    func clearNowPlaying() {
        cancelScheduledReasserts()
        stopOwnershipGuardTimer()
        authoritativeState = nil
        lastNowPlayingSignature = ""
        AudioSessionManager.shared.stopSilentAudioAnchor()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func writeNowPlayingInfo(from state: AuthoritativeNowPlayingState) {
        let elapsed: Double
        if state.isPlaying {
            let delta = max(0, Date().timeIntervalSince(state.updatedAt))
            let projected = state.currentTime + delta
            elapsed = state.duration > 0 ? min(state.duration, projected) : projected
        } else {
            elapsed = state.currentTime
        }

        var info: [String: Any] = [
            MPMediaItemPropertyTitle: state.title,
            MPMediaItemPropertyArtist: state.artist,
            MPMediaItemPropertyAlbumTitle: state.album,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyPlaybackRate: state.isPlaying ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: max(0, elapsed),
        ]

        if state.duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = state.duration
        }

        if let artworkURL = state.artworkURL, let cached = artworkCache[artworkURL] {
            currentArtworkURL = artworkURL
            currentArtworkImage = cached
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: cached.size) { _ in cached }
        } else if let artworkImage = currentArtworkImage, currentArtworkURL == state.artworkURL {
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: artworkImage.size) { _ in artworkImage }
        }

        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func reassertOwnershipIfNeeded() {
        ensureRemoteControlRegistration()
        ensureTrackSwitchCommandsEnabled()

        guard let state = authoritativeState, state.enabled else { return }
        if state.isPlaying {
            AudioSessionManager.shared.ensureSilentAnchorRunningIfNeeded()
        }

        let liveInfo = MPNowPlayingInfoCenter.default().nowPlayingInfo
        let liveTitle = liveInfo?[MPMediaItemPropertyTitle] as? String
        let liveRate = (liveInfo?[MPNowPlayingInfoPropertyPlaybackRate] as? NSNumber)?.doubleValue
        let expectedRate = state.isPlaying ? 1.0 : 0.0
        if liveInfo == nil || liveTitle != state.title || liveRate != expectedRate {
            writeNowPlayingInfo(from: state)
        }
    }

    private func startOwnershipGuardTimer() {
        guard ownershipGuardTimer == nil else { return }
        let timer = Timer(timeInterval: 2.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.authoritativeState?.isPlaying == true else {
                    self.stopOwnershipGuardTimer()
                    return
                }
                self.reassertOwnershipIfNeeded()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        ownershipGuardTimer = timer
    }

    private func stopOwnershipGuardTimer() {
        ownershipGuardTimer?.invalidate()
        ownershipGuardTimer = nil
    }

    private func cancelScheduledReasserts() {
        for item in scheduledReassertWorkItems {
            item.cancel()
        }
        scheduledReassertWorkItems.removeAll()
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
        if let state = authoritativeState, state.enabled {
            writeNowPlayingInfo(from: state)
            return
        }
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

            if let senderWebView {
                self.onWebViewMediaStateChanged?(senderWebView, isPlaying)
                if isPlaying {
                    self.activeWebView = senderWebView
                    self.activeWebViewID = ObjectIdentifier(senderWebView)
                    self.ensureTrackSwitchCommandsEnabled()
                }
                self.onWebViewMediaTelemetry?(senderWebView, telemetry)
            }
        }
    }
}
