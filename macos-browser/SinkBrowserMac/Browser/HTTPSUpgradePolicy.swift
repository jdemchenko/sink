import Foundation

/// Resolves raw address bar input into either a direct URL (with HTTPS-first upgrade)
/// or a search engine query, and tracks hosts that declined HTTPS so fallback works seamlessly.
final class HTTPSUpgradePolicy {
    private var downgradedHosts: Set<String> = []

    func shouldUpgradeToHTTPS(_ url: URL, httpsFirstEnabled: Bool) -> URL? {
        guard httpsFirstEnabled else { return nil }
        guard url.scheme?.lowercased() == "http" else { return nil }
        guard let host = url.host?.lowercased(), !host.isEmpty else { return nil }

        // Never upgrade local development hosts or IP literals
        if host == "localhost" || host == "127.0.0.1" || host.hasSuffix(".local") || isIPAddress(host) {
            return nil
        }
        if downgradedHosts.contains(host) {
            return nil
        }

        var comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
        comps?.scheme = "https"
        return comps?.url
    }

    func markHostDowngraded(_ host: String) {
        downgradedHosts.insert(host.lowercased())
    }

    func resolveInput(_ raw: String, searchEngine: SearchEngine, httpsFirstEnabled: Bool) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        // Direct scheme (https://, http://, sinkbrowser://)
        if trimmed.contains("://"), let url = URL(string: trimmed), let scheme = url.scheme?.lowercased() {
            if scheme == "http", let upgraded = shouldUpgradeToHTTPS(url, httpsFirstEnabled: httpsFirstEnabled) {
                return upgraded
            }
            if scheme == "http" || scheme == "https" {
                return url
            }
        }

        // Looks like a domain / host (no spaces, contains a dot or localhost)
        if !trimmed.contains(" ") && (trimmed.contains(".") || trimmed.hasPrefix("localhost")) {
            let prefix = trimmed.hasPrefix("localhost") ? "http://" : (httpsFirstEnabled ? "https://" : "http://")
            if let candidate = URL(string: prefix + trimmed), candidate.host != nil {
                return candidate
            }
        }

        return searchEngine.searchURL(for: trimmed)
    }

    private func isIPAddress(_ host: String) -> Bool {
        let parts = host.split(separator: ".")
        guard parts.count == 4 else { return false }
        return parts.allSatisfy { Int($0) != nil }
    }

    static func isLikelyHTTPSUpgradeFailure(_ error: Error) -> Bool {
        let nsError = error as NSError
        guard nsError.domain == NSURLErrorDomain else { return false }
        let tlsCodes: Set<Int> = [
            NSURLErrorSecureConnectionFailed,
            NSURLErrorServerCertificateHasBadDate,
            NSURLErrorServerCertificateUntrusted,
            NSURLErrorServerCertificateHasUnknownRoot,
            NSURLErrorServerCertificateNotYetValid,
            NSURLErrorClientCertificateRejected,
            NSURLErrorClientCertificateRequired,
            NSURLErrorCannotConnectToHost,
            NSURLErrorTimedOut,
        ]
        return tlsCodes.contains(nsError.code)
    }
}
