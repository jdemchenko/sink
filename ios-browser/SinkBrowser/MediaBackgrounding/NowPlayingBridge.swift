import Foundation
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

/// Lightweight telemetry bridge for `WKWebView` media state (tab audio indicator & active WebView tracking).
///
/// Intentionally does NOT hijack `MPNowPlayingInfoCenter` or `MPRemoteCommandCenter` from the host UI
/// process: `WKWebView` (`com.apple.WebKit.GPU`) natively populates iOS Lock Screen Now Playing,
/// Control Center, Dynamic Island, and AirPods remote controls for `<video>`/`<audio>` playback.
/// Writing `MPNowPlayingInfoCenter` or installing host-process `MPRemoteCommandCenter` targets while
/// WebKit GPU plays media causes ownership conflicts and spurious pauses on foreground/unlock.
@MainActor
final class NowPlayingBridge: NSObject, ObservableObject, WKScriptMessageHandler {
    @Published private(set) var latestMedia: ActiveMediaTelemetry?
    @Published private(set) var activeWebViewID: ObjectIdentifier?

    weak var activeWebView: WKWebView?

    var onWebViewMediaStateChanged: ((WKWebView, Bool) -> Void)?

    override init() {
        super.init()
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
