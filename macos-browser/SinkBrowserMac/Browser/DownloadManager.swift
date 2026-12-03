import AppKit
import Combine
import Foundation
import WebKit

@MainActor
final class DownloadManager: NSObject, ObservableObject, WKDownloadDelegate {
    @Published private(set) var items: [DownloadItem] = []

    private var activeDownloads: [ObjectIdentifier: (itemId: UUID, download: WKDownload, progressObs: NSKeyValueObservation?, destinationURL: URL?)] = [:]

    var downloadsDirectory: URL {
        if let userDownloads = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first {
            return userDownloads
        }
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let fallback = appSupport.appendingPathComponent("SinkBrowserMac/Downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: fallback, withIntermediateDirectories: true)
        return fallback
    }

    var activeCount: Int {
        items.filter {
            if case .downloading = $0.state { return true }
            return false
        }.count
    }

    override init() {
        super.init()
    }

    func track(download: WKDownload) {
        download.delegate = self
        let itemId = UUID()
        let filename = download.originalRequest?.url?.lastPathComponent.nilIfEmpty ?? "Файл"
        let item = DownloadItem(
            id: itemId,
            filename: filename,
            sourceURL: download.originalRequest?.url,
            state: .downloading(progress: 0, bytesWritten: 0, expectedBytes: -1)
        )
        items.insert(item, at: 0)

        let obs = download.progress.observe(\.fractionCompleted, options: [.new]) { [weak self] progress, _ in
            Task { @MainActor in
                self?.updateProgress(
                    itemId: itemId,
                    fraction: progress.fractionCompleted,
                    completed: progress.completedUnitCount,
                    total: progress.totalUnitCount
                )
            }
        }
        activeDownloads[ObjectIdentifier(download)] = (itemId, download, obs, nil)
    }

    func cancel(_ item: DownloadItem) {
        guard let entry = activeDownloads.values.first(where: { $0.itemId == item.id }) else { return }
        entry.download.cancel { _ in }
        entry.progressObs?.invalidate()
        activeDownloads.removeValue(forKey: ObjectIdentifier(entry.download))
        updateState(itemId: item.id, state: .cancelled)
    }

    func revealInFinder(_ item: DownloadItem) {
        guard case .completed(let fileURL) = item.state else { return }
        NSWorkspace.shared.activateFileViewerSelecting([fileURL])
    }

    func openFile(_ item: DownloadItem) {
        guard case .completed(let fileURL) = item.state else { return }
        NSWorkspace.shared.open(fileURL)
    }

    func remove(_ item: DownloadItem) {
        if case .completed(let url) = item.state {
            try? FileManager.default.removeItem(at: url)
        }
        items.removeAll { $0.id == item.id }
    }

    func clearFinished() {
        items.removeAll { item in
            if case .downloading = item.state { return false }
            return true
        }
    }

    // MARK: - WKDownloadDelegate

    nonisolated func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        Task { @MainActor in
            let safeName = suggestedFilename.isEmpty ? "download.bin" : suggestedFilename
            let destination = uniqueFileURL(in: downloadsDirectory, filename: safeName)
            let key = ObjectIdentifier(download)
            if var entry = activeDownloads[key] {
                entry.destinationURL = destination
                activeDownloads[key] = entry
                if let idx = items.firstIndex(where: { $0.id == entry.itemId }) {
                    items[idx].filename = destination.lastPathComponent
                }
            }
            completionHandler(destination)
        }
    }

    nonisolated func downloadDidFinish(_ download: WKDownload) {
        Task { @MainActor in
            let key = ObjectIdentifier(download)
            guard let entry = activeDownloads.removeValue(forKey: key) else { return }
            entry.progressObs?.invalidate()
            if let dest = entry.destinationURL {
                updateState(itemId: entry.itemId, state: .completed(fileURL: dest))
            } else {
                updateState(itemId: entry.itemId, state: .failed(message: "Файл не сохранён"))
            }
        }
    }

    nonisolated func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        Task { @MainActor in
            let key = ObjectIdentifier(download)
            guard let entry = activeDownloads.removeValue(forKey: key) else { return }
            entry.progressObs?.invalidate()
            updateState(itemId: entry.itemId, state: .failed(message: error.localizedDescription))
        }
    }

    // MARK: - Helpers

    private func updateProgress(itemId: UUID, fraction: Double, completed: Int64, total: Int64) {
        guard let idx = items.firstIndex(where: { $0.id == itemId }) else { return }
        items[idx].state = .downloading(progress: max(0, min(1, fraction)), bytesWritten: completed, expectedBytes: total)
    }

    private func updateState(itemId: UUID, state: DownloadItem.State) {
        guard let idx = items.firstIndex(where: { $0.id == itemId }) else { return }
        items[idx].state = state
    }

    private func uniqueFileURL(in directory: URL, filename: String) -> URL {
        var candidate = directory.appendingPathComponent(filename)
        if !FileManager.default.fileExists(atPath: candidate.path) {
            return candidate
        }
        let stem = candidate.deletingPathExtension().lastPathComponent
        let ext = candidate.pathExtension
        var counter = 1
        while FileManager.default.fileExists(atPath: candidate.path) {
            let newName = ext.isEmpty ? "\(stem) (\(counter))" : "\(stem) (\(counter)).\(ext)"
            candidate = directory.appendingPathComponent(newName)
            counter += 1
        }
        return candidate
    }
}

private extension String {
    var nilIfEmpty: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
