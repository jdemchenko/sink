import AVFoundation
import Foundation

/// Manages the host app's `AVAudioSession` and an in-process silent PCM `AVAudioPlayer` anchor
/// so iOS `mediaremoted` promotes `SinkBrowser` as the active Lock Screen / Control Center Now Playing
/// owner (preempting prior native music apps such as Yandex Music) and NEVER hands remote commands
/// back to another app during screen lock, buffering, or YouTube track transitions.
///
/// Key iOS invariants:
/// - Category is strictly `.playback`, mode `.default`, `options: []` (NO `.mixWithOthers`, which
///   would disqualify the app from Now Playing ownership, and NO `.longFormAudio`, which previously
///   triggered WebKit GPU audio preemption on unlock).
/// - NEVER calls `AVAudioSession.sharedInstance().setActive(false)` during pause, background, or lock.
/// - NEVER calls `setActive(true)` on foreground unlock (`didBecomeActive`).
/// - Because the silent PCM `AVAudioPlayer` runs inside `SinkBrowser`'s OWN `AVAudioSession` (shared
///   with `SinkBrowser`'s `WKWebView` / `com.apple.WebKit.GPU`), it mixes transparently with WebKit
///   audio without interrupting it, while keeping an active unmuted host-process audio render client
///   alive in `mediaserverd` / `mediaremoted`.
@MainActor
final class AudioSessionManager {
    static let shared = AudioSessionManager()

    var onInterruptionBegan: (() -> Void)?
    var onInterruptionEnded: ((_ shouldResume: Bool) -> Void)?

    private var hasConfiguredCategory = false
    private var isSessionActive = false
    private var isObservingNotifications = false
    private var silentAnchorPlayer: AVAudioPlayer?
    private lazy var silentWAVData: Data = Self.makeSilentPCM16WAVData(sampleRate: 8_000, durationSeconds: 1)

    private init() {}

    var isSilentAnchorPlaying: Bool {
        silentAnchorPlayer?.isPlaying == true
    }

    /// Call once at app launch before any WebView plays audio.
    func configureForWebKitPlaybackOnce() {
        guard !hasConfiguredCategory else { return }
        hasConfiguredCategory = true

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
            isSessionActive = true
        } catch {
            print("[AudioSessionManager] Initial playback session note: \(error)")
        }

        installObserversIfNeeded()
    }

    /// Claims iOS playback & Now Playing ownership for `SinkBrowser`, preempting any prior native
    /// music app (e.g. Yandex Music) and starting the in-process silent PCM keep-alive anchor.
    ///
    /// Pass `forceReactivate: true` on explicit Play / Next / Prev so we always take audio focus
    /// even if another music app was playing right before the user tapped Play in Sink.
    func claimPlaybackOwnership(forceReactivate: Bool = false) {
        installObserversIfNeeded()

        let session = AVAudioSession.sharedInstance()
        let needsActivation =
            !isSessionActive
            || session.category != .playback
            || session.isOtherAudioPlaying
            || forceReactivate

        if needsActivation {
            do {
                try session.setCategory(.playback, mode: .default, options: [])
                try session.setActive(true)
                hasConfiguredCategory = true
                isSessionActive = true
            } catch {
                print("[AudioSessionManager] Claim playback session note: \(error)")
            }
        }

        startSilentAudioAnchorIfNeeded()
    }

    /// Ensures the `.playback` session and silent PCM anchor remain active when locking / entering
    /// background while Sink or a browser tab is playing media.
    func ensurePlaybackCategoryActiveForBackground() {
        claimPlaybackOwnership(forceReactivate: !isSessionActive)
    }

    /// Keeps the silent PCM keep-alive anchor running if we currently believe media is playing.
    func ensureSilentAnchorRunningIfNeeded() {
        if silentAnchorPlayer?.isPlaying != true {
            claimPlaybackOwnership(forceReactivate: !isSessionActive)
        }
    }

    /// Stops the silent PCM keep-alive loop (e.g. on explicit user pause/stop or audio interruption).
    /// Intentionally does NOT call `AVAudioSession.setActive(false)` so Lock Screen Now Playing stays
    /// anchored to `SinkBrowser` while a Sink queue is paused.
    func stopSilentAudioAnchor() {
        if let player = silentAnchorPlayer, player.isPlaying {
            player.stop()
        }
    }

    private func startSilentAudioAnchorIfNeeded() {
        if let player = silentAnchorPlayer {
            if !player.isPlaying {
                player.currentTime = 0
                player.play()
            }
            return
        }

        do {
            let player = try AVAudioPlayer(data: silentWAVData, fileTypeHint: AVFileType.wav.rawValue)
            player.numberOfLoops = -1
            // All PCM samples are 0x0000 (bit-exact silence). Keeping volume = 1.0 prevents
            // CoreAudio / mediaserverd from optimizing away a zero-volume player as muted/inactive.
            player.volume = 1.0
            player.prepareToPlay()
            player.play()
            silentAnchorPlayer = player
        } catch {
            print("[AudioSessionManager] Silent anchor init note: \(error)")
        }
    }

    private func installObserversIfNeeded() {
        guard !isObservingNotifications else { return }
        isObservingNotifications = true

        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notification in
            guard
                let info = notification.userInfo,
                let rawType = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                let type = AVAudioSession.InterruptionType(rawValue: rawType)
            else { return }

            let rawOptions = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let shouldResume = AVAudioSession.InterruptionOptions(rawValue: rawOptions).contains(.shouldResume)

            Task { @MainActor [weak self] in
                guard let self else { return }
                switch type {
                case .began:
                    self.isSessionActive = false
                    self.stopSilentAudioAnchor()
                    self.onInterruptionBegan?()
                case .ended:
                    if shouldResume {
                        self.claimPlaybackOwnership(forceReactivate: true)
                    }
                    self.onInterruptionEnded?(shouldResume)
                @unknown default:
                    break
                }
            }
        }

        NotificationCenter.default.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let wasAnchoring = self.isSilentAnchorPlaying
                self.silentAnchorPlayer = nil
                self.hasConfiguredCategory = false
                self.isSessionActive = false
                self.configureForWebKitPlaybackOnce()
                if wasAnchoring {
                    self.claimPlaybackOwnership(forceReactivate: true)
                }
            }
        }
    }

    /// Generates an in-memory standard RIFF/WAVE 16-bit mono PCM silent buffer (all zero samples).
    private static func makeSilentPCM16WAVData(sampleRate: UInt32, durationSeconds: UInt32) -> Data {
        let numChannels: UInt16 = 1
        let bitsPerSample: UInt16 = 16
        let blockAlign = numChannels * (bitsPerSample / 8)
        let byteRate = sampleRate * UInt32(blockAlign)
        let dataSize = byteRate * durationSeconds
        let chunkSize = 36 + dataSize

        var data = Data(capacity: Int(44 + dataSize))
        func appendLE<T: FixedWidthInteger>(_ value: T) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }

        data.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // "RIFF"
        appendLE(chunkSize)
        data.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // "WAVE"
        data.append(contentsOf: [0x66, 0x6D, 0x74, 0x20]) // "fmt "
        appendLE(UInt32(16))                              // PCM subchunk size
        appendLE(UInt16(1))                               // AudioFormat = PCM
        appendLE(numChannels)
        appendLE(sampleRate)
        appendLE(byteRate)
        appendLE(blockAlign)
        appendLE(bitsPerSample)
        data.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // "data"
        appendLE(dataSize)
        data.append(Data(count: Int(dataSize)))           // Zero PCM samples (bit-exact silence)
        return data
    }
}
