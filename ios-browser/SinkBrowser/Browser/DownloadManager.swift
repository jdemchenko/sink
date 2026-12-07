import Foundation
import WebKit

@MainActor
final class DownloadManager: NSObject, ObservableObject {
    @Published private(set) var items: [DownloadItem] = []

    private var activeDownloads: [ObjectIdentifier: (UUID, WKDownload)] = [:]
    private var progressObservations: [UUID: NSKeyValueObservation] = [:]
    private let downloadsDirectory: URL
    private let manifestURL: URL

    var activeCount: Int {
        items.filter { $0.state == .downloading }.count
    }

    override init() {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
        self.downloadsDirectory = docs.appendingPathComponent("Downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: downloadsDirectory, withIntermediateDirectories: true)
        self.manifestURL = downloadsDirectory.appendingPathComponent(".manifest.json")
        super.init()
        loadManifest()
    }

    func track(download: WKDownload, suggestedFilename: String? = nil) {
        let id = UUID()
        let filename = suggestedFilename ?? download.originalRequest?.url?.lastPathComponent ?? "file"
        let item = DownloadItem(
            id: id,
            filename: filename.isEmpty ? "file" : filename,
            sourceURLString: download.originalRequest?.url?.absoluteString ?? "",
            localPath: nil,
            totalBytes: 0,
            receivedBytes: 0,
            state: .downloading,
            errorMessage: nil,
            createdAt: Date()
        )
        items.insert(item, at: 0)
        activeDownloads[ObjectIdentifier(download)] = (id, download)
        download.delegate = self

        let obs = download.progress.observe(\.fractionCompleted, options: [.new]) { [weak self] progress, _ in
            Task { @MainActor in
                guard let self, let idx = self.items.firstIndex(where: { $0.id == id }) else { return }
                self.items[idx].totalBytes = progress.totalUnitCount
                self.items[idx].receivedBytes = progress.completedUnitCount
            }
        }
        progressObservations[id] = obs
        saveManifest()
    }

    func cancel(_ item: DownloadItem) {
        if let entry = activeDownloads.values.first(where: { $0.0 == item.id }) {
            entry.1.cancel()
        }
        if let idx = items.firstIndex(where: { $0.id == item.id }) {
            items[idx].state = .cancelled
        }
        progressObservations[item.id] = nil
        saveManifest()
    }

    func delete(_ item: DownloadItem) {
        if let localURL = item.localURL {
            try? FileManager.default.removeItem(at: localURL)
        }
        items.removeAll { $0.id == item.id }
        saveManifest()
    }

    private func uniqueDestination(for filename: String) -> URL {
        let sanitized = filename.replacingOccurrences(of: "/", with: "_")
        var dest = downloadsDirectory.appendingPathComponent(sanitized)
        var counter = 1
        let base = dest.deletingPathExtension().lastPathComponent
        let ext = dest.pathExtension
        while FileManager.default.fileExists(atPath: dest.path) {
            let nextName = ext.isEmpty ? "\(base) (\(counter))" : "\(base) (\(counter)).\(ext)"
            dest = downloadsDirectory.appendingPathComponent(nextName)
            counter += 1
        }
        return dest
    }

    private func loadManifest() {
        guard let data = try? Data(contentsOf: manifestURL),
              let decoded = try? JSONDecoder().decode([DownloadItem].self, from: data) else { return }
        items = decoded.filter { item in
            if item.state == .completed, let path = item.localPath {
                return FileManager.default.fileExists(atPath: path)
            }
            return item.state != .downloading
        }
    }

    private func saveManifest() {
        if let data = try? JSONEncoder().encode(items) {
            try? data.write(to: manifestURL, options: .atomic)
        }
    }
}

extension DownloadManager: WKDownloadDelegate {
    nonisolated func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String
    ) async -> URL? {
        await MainActor.run {
            let key = ObjectIdentifier(download)
            let dest = self.uniqueDestination(for: suggestedFilename)
            if let (id, _) = self.activeDownloads[key],
               let idx = self.items.firstIndex(where: { $0.id == id }) {
                self.items[idx].filename = dest.lastPathComponent
                self.items[idx].localPath = dest.path
                self.items[idx].totalBytes = max(0, response.expectedContentLength)
                self.saveManifest()
            }
            return dest
        }
    }

    nonisolated func downloadDidFinish(_ download: WKDownload) {
        Task { @MainActor in
            let key = ObjectIdentifier(download)
            if let (id, _) = self.activeDownloads.removeValue(forKey: key),
               let idx = self.items.firstIndex(where: { $0.id == id }) {
                self.items[idx].state = .completed
                if self.items[idx].totalBytes > 0 {
                    self.items[idx].receivedBytes = self.items[idx].totalBytes
                }
                self.progressObservations[id] = nil
                self.saveManifest()
            }
        }
    }

    nonisolated func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        Task { @MainActor in
            let key = ObjectIdentifier(download)
            if let (id, _) = self.activeDownloads.removeValue(forKey: key),
               let idx = self.items.firstIndex(where: { $0.id == id }) {
                self.items[idx].state = .failed
                self.items[idx].errorMessage = error.localizedDescription
                self.progressObservations[id] = nil
                self.saveManifest()
            }
        }
    }
}
