import AVFoundation
import Foundation

/// Configures the host app's `AVAudioSession` category ONCE at launch for background playback
/// compatibility, WITHOUT calling `setActive(true)` or `.longFormAudio` during WebKit playback.
///
/// Why: On iOS, `WKWebView` renders and plays media inside the out-of-process `com.apple.WebKit.GPU`
/// daemon, which manages its own `AVAudioSession` and `MPNowPlayingInfoCenter`. Calling
/// `AVAudioSession.sharedInstance().setActive(true)` (especially with `.longFormAudio`) from the
/// host UI process while WebKit is playing preempts/interrupts WebKit's GPU audio session and
/// causes immediate auto-pauses in foreground and right after unlocking the phone.
@MainActor
final class AudioSessionManager {
    static let shared = AudioSessionManager()

    private var hasConfiguredCategory = false

    private init() {}

    /// Call once at app launch so iOS treats the app as playback-capable (respecting `UIBackgroundModes: audio`
    /// and playing audio even when the hardware silent switch is enabled) while letting WebKit GPU
    /// exclusively own audio session activation/deactivation and interruptions.
    func configureForWebKitPlaybackOnce() {
        guard !hasConfiguredCategory else { return }
        hasConfiguredCategory = true

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [])
        } catch {
            print("[AudioSessionManager] Category configuration note: \(error)")
        }
    }
}
