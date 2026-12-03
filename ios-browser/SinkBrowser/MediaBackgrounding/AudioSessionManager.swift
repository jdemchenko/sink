import AVFoundation
import Foundation

/// Manages the host app's `AVAudioSession` for reliable iOS background / lock-screen audio playback
/// alongside `WKWebView` (`com.apple.WebKit.GPU`).
///
/// Key rules:
/// - Configure `.playback` (WITHOUT `.longFormAudio` and WITHOUT `.mixWithOthers`) and activate it
///   ONCE at launch on a serial background queue (avoiding `AVAudioSession_iOS.mm` main-thread UI
///   unresponsiveness warnings) so iOS registers the app as a background-audio playback app with
///   `UIBackgroundModes: audio` and never suspends WebContent during brief screen-lock transitions.
/// - NEVER call `setActive(true)` during active foreground WebKit playback or on screen unlock
///   (`didBecomeActive`), which would preempt WebKit GPU's active audio pipeline.
/// - NEVER call `setActive(false)`.
/// - Observe `AVAudioSession.interruptionNotification` so real interruptions (phone calls, Siri,
///   alarms, another app explicitly taking audio focus) pause auto-resume cleanly and resume only
///   when `.ended` carries `.shouldResume`.
@MainActor
final class AudioSessionManager {
    static let shared = AudioSessionManager()

    var onInterruptionBegan: (() -> Void)?
    var onInterruptionEnded: ((_ shouldResume: Bool) -> Void)?

    private var hasConfiguredCategory = false
    private var isObservingNotifications = false
    private let sessionQueue = DispatchQueue(label: "bot.grok.sink.audioSession", qos: .userInitiated)

    private init() {}

    /// Call once at app launch before any WebView plays audio.
    func configureForWebKitPlaybackOnce() {
        guard !hasConfiguredCategory else { return }
        hasConfiguredCategory = true

        sessionQueue.async {
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.playback, mode: .default, options: [])
                try session.setActive(true)
            } catch {
                print("[AudioSessionManager] Initial playback session note: \(error)")
            }
        }

        installObserversIfNeeded()
    }

    /// Re-assert `.playback` category and activate ONLY when preparing to enter background if the
    /// session was previously deactivated by the OS and no other app is currently playing.
    func ensurePlaybackCategoryActiveForBackground() {
        sessionQueue.async {
            let session = AVAudioSession.sharedInstance()
            if session.category != .playback {
                do {
                    try session.setCategory(.playback, mode: .default, options: [])
                } catch {
                    print("[AudioSessionManager] Category restore note: \(error)")
                }
            }
            if !session.isOtherAudioPlaying {
                do {
                    try session.setActive(true)
                } catch {
                    print("[AudioSessionManager] Background activate note: \(error)")
                }
            }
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
                    self.onInterruptionBegan?()
                case .ended:
                    if shouldResume {
                        self.sessionQueue.async {
                            do {
                                try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
                                try AVAudioSession.sharedInstance().setActive(true)
                            } catch {
                                print("[AudioSessionManager] Post-interruption activate note: \(error)")
                            }
                        }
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
                self?.hasConfiguredCategory = false
                self?.configureForWebKitPlaybackOnce()
            }
        }
    }
}
