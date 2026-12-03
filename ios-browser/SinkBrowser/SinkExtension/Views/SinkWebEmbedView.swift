import SwiftUI
import UIKit
import WebKit

/// Renders the persistent embedded `sink.apps.grok.bot` WKWebView directly inside the extension drawer
/// (full SPA: Telegram Login via SinkMusicTgBot, Lyrics / «Слова», Queue, YouTube dock).
struct SinkWebEmbedView: UIViewRepresentable {
    @ObservedObject var sink: SinkExtensionController

    func makeUIView(context: Context) -> UIView {
        let container = UIView(frame: .zero)
        container.backgroundColor = .systemBackground
        attachSinkWebView(to: container)
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        attachSinkWebView(to: uiView)
    }

    private func attachSinkWebView(to container: UIView) {
        let webView = sink.ensureSinkWebViewLoaded()
        if webView.superview !== container {
            container.subviews.forEach { $0.removeFromSuperview() }
            webView.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(webView)
            NSLayoutConstraint.activate([
                webView.topAnchor.constraint(equalTo: container.topAnchor),
                webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
                webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
                webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            ])
        }
    }
}
