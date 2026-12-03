import Combine
import Foundation

/// macOS counterpart to iOS's `AudioSessionManager`.
///
/// macOS does not use `AVAudioSession`; instead, macOS throttles hidden/backgrounded apps via
/// **App Nap**, which can stall `WKWebView` timers, MediaSession callbacks, and embedded loopback
/// HTTP traffic while audio is playing in another Space or minimized window.
///
/// Holding a `ProcessInfo` activity token (`.userInitiatedAllowingIdleSystemSleep`) prevents App Nap
/// while still allowing the Mac to sleep normally when idle.
@MainActor
final class MacBackgroundActivityManager: ObservableObject {
    static let shared = MacBackgroundActivityManager()

    @Published private(set) var isActivityHeld: Bool = false
    @Published private(set) var statusDescription: String = "Готов к фоновому воспроизведению"

    private var mediaActivityToken: NSObjectProtocol?

    private init() {}

    func configure(preventAppNap: Bool) {
        if preventAppNap {
            ensureMediaActivityHeld()
        } else {
            releaseMediaActivity()
        }
    }

    func ensureMediaActivityHeld() {
        guard mediaActivityToken == nil else { return }
        mediaActivityToken = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
            reason: "Синк Браузер поддерживает фоновое воспроизведение аудио и локальный сервер Синк"
        )
        isActivityHeld = true
        statusDescription = "App Nap отключён (фоновый звук защищён)"
    }

    func releaseMediaActivity() {
        if let token = mediaActivityToken {
            ProcessInfo.processInfo.endActivity(token)
            mediaActivityToken = nil
        }
        isActivityHeld = false
        statusDescription = "Стандартный режим энергосбережения macOS"
    }

    func beginShortTask(reason: String) -> NSObjectProtocol {
        ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep],
            reason: reason
        )
    }

    func endShortTask(_ token: NSObjectProtocol?) {
        guard let token else { return }
        ProcessInfo.processInfo.endActivity(token)
    }
}
