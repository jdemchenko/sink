import AVFoundation
import Foundation

@MainActor
final class AudioSessionManager {
    static let shared = AudioSessionManager()

    var onShouldPauseForRouteChange: (() -> Void)?
    var onInterruptionBegan: (() -> Void)?
    var onInterruptionEndedShouldResume: (() -> Void)?

    private var isConfigured = false

    private init() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance()
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance()
        )
    }

    func activatePlaybackSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            // `.playback` automatically routes to speaker, Bluetooth A2DP, and AirPlay
            // and permits audio while the device is locked (with UIBackgroundModes: audio).
            if !isConfigured {
                try session.setCategory(.playback, mode: .default, policy: .longFormAudio, options: [])
                isConfigured = true
            }
            try session.setActive(true)
        } catch {
            // Fallback without longFormAudio if unavailable
            do {
                try session.setCategory(.playback, mode: .default, options: [])
                try session.setActive(true)
                isConfigured = true
            } catch {
                print("[AudioSessionManager] Failed to activate playback session: \(error)")
            }
        }
    }

    func deactivateIfIdle() {
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            // Non-fatal if WebKit holds an active media stream
        }
    }

    @objc private func handleInterruption(_ notification: Notification) {
        guard
            let info = notification.userInfo,
            let rawType = info[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: rawType)
        else { return }

        Task { @MainActor in
            switch type {
            case .began:
                self.onInterruptionBegan?()
            case .ended:
                let rawOptions = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions)
                if options.contains(.shouldResume) {
                    self.activatePlaybackSession()
                    self.onInterruptionEndedShouldResume?()
                }
            @unknown default:
                break
            }
        }
    }

    @objc private func handleRouteChange(_ notification: Notification) {
        guard
            let info = notification.userInfo,
            let rawReason = info[AVAudioSessionRouteChangeReasonKey] as? UInt,
            let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason)
        else { return }

        // Pause cleanly when headphones/AirPods disconnect (expected iOS media UX)
        if reason == .oldDeviceUnavailable {
            Task { @MainActor in
                self.onShouldPauseForRouteChange?()
            }
        }
    }
}
