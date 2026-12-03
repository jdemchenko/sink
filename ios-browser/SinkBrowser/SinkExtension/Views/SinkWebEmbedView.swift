import SwiftUI
import UIKit
import WebKit

/// Renders the persistent embedded local Sink WKWebView directly inside the extension drawer
/// (full SPA: Lyrics / «Слова», Queue, YouTube dock, optional Telegram Login).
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
