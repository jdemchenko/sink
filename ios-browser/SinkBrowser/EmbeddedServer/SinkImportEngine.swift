import Foundation

struct SinkStoredImportJob: Codable, Sendable {
    let id: String
    var status: String // "queued" | "running" | "succeeded" | "failed"
    var platform: SinkSourcePlatform
    var sourceUrl: String
    var playlistName: String
    let createdAt: String
    var updatedAt: String
    var finishedAt: String?
    var message: String
    var total: Int
    var processed: Int
    var matched: Int
    var unmatched: Int
    var playlistId: String?
    var error: String?
    var tracks: [SinkMatchedTrack]
    var pendingSourceTracks: [SinkSourceTrack]
    var cursor: Int
}

struct SinkPublicImportJob: Encodable, Sendable {
    let id: String
    let status: String
    let platform: SinkSourcePlatform
    let sourceUrl: String
    let playlistName: String
    let createdAt: String
    let updatedAt: String
    let finishedAt: String?
    let message: String
    let total: Int
    let processed: Int
    let matched: Int
    let unmatched: Int
    let playlistId: String?
    let error: String?
    let tracks: [SinkMatchedTrack]

    init(from stored: SinkStoredImportJob) {
        self.id = stored.id
        self.status = stored.status
        self.platform = stored.platform
        self.sourceUrl = stored.sourceUrl
        self.playlistName = stored.playlistName
        self.createdAt = stored.createdAt
        self.updatedAt = stored.updatedAt
        self.finishedAt = stored.finishedAt
        self.message = stored.message
        self.total = stored.total
        self.processed = stored.processed
        self.matched = stored.matched
        self.unmatched = stored.unmatched
        self.playlistId = stored.playlistId
        self.error = stored.error
        self.tracks = stored.tracks
    }
}

extension SinkImportJob {
    init(from publicJob: SinkPublicImportJob) {
        self.init(
            id: publicJob.id,
            status: publicJob.status,
            platform: publicJob.platform.rawValue,
            sourceUrl: publicJob.sourceUrl,
            playlistName: publicJob.playlistName,
            message: publicJob.message,
            total: publicJob.total,
            processed: publicJob.processed,
            matched: publicJob.matched,
            unmatched: publicJob.unmatched,
            playlistId: publicJob.playlistId,
            error: publicJob.error,
            tracks: publicJob.tracks.map { t in
                SinkImportJobTrack(
                    id: t.id,
                    title: t.title,
                    artist: t.artist,
                    durationSec: Double(t.durationSec),
                    artworkUrl: t.artworkUrl,
                    sourceUrl: t.sourceUrl,
                    platform: t.platform.rawValue,
                    youtubeVideoId: t.youtubeVideoId,
                    youtubeTitle: t.youtubeTitle,
                    matchStatus: t.matchStatus,
                    matchNote: t.matchNote
                )
            }
        )
    }
}

/// Progressive import engine running natively on-device, persisted to local SQLite.
actor SinkImportEngine {
    static let shared = SinkImportEngine()

    private let store: SinkSQLiteStore
    private let batchSize = 4
    private let maxTracks = 1000
    private var cache: [String: SinkStoredImportJob] = [:]

    init(store: SinkSQLiteStore = .shared) {
        self.store = store
    }

    func startImport(url rawURL: String, playlistName customName: String?) async throws -> SinkPublicImportJob {
        let trimmed = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw SinkServerError(message: "Вставь ссылку Spotify, Яндекс Музыки или YouTube (трек или плейлист).")
        }

        // Fast upfront validation before creating job
        let resolved = try await SinkURLParser.resolveSourceURL(trimmed)
        let parsed = try SinkURLParser.parseSourceURL(resolved)

        let now = Self.isoNow()
        let id = Self.makeJobId()
        var job = SinkStoredImportJob(
            id: id,
            status: "running",
            platform: parsed.platform,
            sourceUrl: parsed.canonicalURL,
            playlistName: customName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
            createdAt: now,
            updatedAt: now,
            finishedAt: nil,
            message: "Загружаем треки…",
            total: 0,
            processed: 0,
            matched: 0,
            unmatched: 0,
            playlistId: nil,
            error: nil,
            tracks: [],
            pendingSourceTracks: [],
            cursor: 0
        )
        await persist(job)

        do {
            let source = try await SinkSourceFetchers.loadSourceTracks(url: resolved)
            let plId = Self.makePlaylistId()
            let cleanCustom = customName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let title = !cleanCustom.isEmpty ? cleanCustom : (source.title.isEmpty ? "Импорт" : source.title)
            let knownTotal = source.truncatedFrom ?? source.tracks.count
            let truncated = source.tracks.count > maxTracks || (source.truncatedFrom ?? 0) > maxTracks
            let tracks = Array(source.tracks.prefix(maxTracks))

            let message: String
            if tracks.isEmpty {
                message = "В ссылке нет треков."
            } else if source.embedCapped {
                message = "Spotify в превью отдал \(tracks.count) треков (полный список недоступен). Можно слушать по мере появления."
            } else if truncated {
                message = "В плейлисте \(knownTotal) треков — берём первые \(tracks.count). Можно слушать по мере появления."
            } else {
                message = "Найдено треков: \(tracks.count). Можно слушать по мере появления."
            }

            job.platform = source.platform
            job.sourceUrl = source.sourceUrl
            job.playlistName = title
            job.playlistId = plId
            job.total = tracks.count
            job.pendingSourceTracks = tracks
            job.cursor = 0
            job.message = message
            job.updatedAt = Self.isoNow()
            if tracks.isEmpty {
                job.status = "succeeded"
                job.finishedAt = Self.isoNow()
            } else {
                job.status = "running"
            }
            await persist(job)
            return SinkPublicImportJob(from: job)
        } catch {
            let msg = (error as? SinkServerError)?.message ?? error.localizedDescription
            job.status = "failed"
            job.error = msg
            job.message = msg
            job.updatedAt = Self.isoNow()
            job.finishedAt = Self.isoNow()
            await persist(job)
            return SinkPublicImportJob(from: job)
        }
    }

    func getJob(id: String) async -> SinkPublicImportJob? {
        guard let job = await loadJob(id: id) else { return nil }
        return SinkPublicImportJob(from: job)
    }

    /// Returns the most recent unfinished ("running" or "queued") import job from SQLite so
    /// imports can resume seamlessly after background suspension or app relaunch.
    func latestIncompleteJob() async -> SinkPublicImportJob? {
        guard let raw = await store.loadLatestImportJobJSON(),
              let data = raw.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(SinkStoredImportJob.self, from: data)
        else { return nil }
        guard decoded.status == "running" || decoded.status == "queued" else { return nil }
        cache[decoded.id] = decoded
        return SinkPublicImportJob(from: decoded)
    }

    func stepImport(jobId: String) async throws -> SinkPublicImportJob {
        guard var job = await loadJob(id: jobId) else {
            throw SinkServerError(message: "Задача не найдена")
        }
        if job.status == "succeeded" || job.status == "failed" {
            return SinkPublicImportJob(from: job)
        }

        let pending = job.pendingSourceTracks
        let cursor = job.cursor
        if pending.isEmpty || cursor >= pending.count {
            job.status = "succeeded"
            job.finishedAt = Self.isoNow()
            job.updatedAt = Self.isoNow()
            job.pendingSourceTracks = []
            job.cursor = pending.count
            job.message = "Готово: \(job.matched) на YouTube, \(job.unmatched) без совпадения."
            await persist(job)
            return SinkPublicImportJob(from: job)
        }

        let end = min(pending.count, cursor + batchSize)
        let batchSlice = Array(pending[cursor..<end])
        let enrichedBatch = (job.platform == .spotify)
            ? await SinkSourceFetchers.enrichSpotifyTracks(batchSlice)
            : batchSlice

        var updatedPending = pending
        if job.platform == .spotify {
            for idx in 0..<enrichedBatch.count {
                updatedPending[cursor + idx] = enrichedBatch[idx]
            }
        }

        var matchedBatch: [SinkMatchedTrack] = []
        for track in enrichedBatch {
            let result = await SinkSourceFetchers.matchTrackToYouTube(track: track, platform: job.platform)
            matchedBatch.append(result)
            if job.platform != .youtube {
                try? await Task.sleep(nanoseconds: 60_000_000)
            }
        }

        job.tracks.append(contentsOf: matchedBatch)
        let matched = job.tracks.filter { $0.matchStatus == "matched" }.count
        let unmatched = job.tracks.count - matched
        let nextCursor = cursor + batchSlice.count
        let finished = nextCursor >= updatedPending.count

        job.processed = nextCursor
        job.matched = matched
        job.unmatched = unmatched
        job.cursor = nextCursor
        job.pendingSourceTracks = finished ? [] : updatedPending
        job.status = finished ? "succeeded" : "running"
        job.updatedAt = Self.isoNow()
        if finished {
            job.finishedAt = Self.isoNow()
            job.message = "Готово: \(matched) на YouTube, \(unmatched) без совпадения."
        } else {
            job.message = "Обработано \(nextCursor)/\(updatedPending.count) · найдено \(matched) · можно слушать"
        }

        await persist(job)
        return SinkPublicImportJob(from: job)
    }

    // MARK: - Persistence Helpers

    private func loadJob(id: String) async -> SinkStoredImportJob? {
        if let cached = cache[id] { return cached }
        guard let raw = await store.loadImportJobJSON(id: id),
              let data = raw.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(SinkStoredImportJob.self, from: data)
        else { return nil }
        cache[id] = decoded
        return decoded
    }

    private func persist(_ job: SinkStoredImportJob) async {
        cache[job.id] = job
        if let data = try? JSONEncoder().encode(job),
           let json = String(data: data, encoding: .utf8) {
            await store.saveImportJobJSON(json, id: job.id)
        }
    }

    private static func isoNow() -> String {
        ISO8601DateFormatter().string(from: Date())
    }

    private static func makeJobId() -> String {
        let ts = String(Int64(Date().timeIntervalSince1970 * 1000), radix: 36)
        let hex = randomHex(byteCount: 12)
        return "job-\(ts)-\(hex)"
    }

    private static func makePlaylistId() -> String {
        let ts = String(Int64(Date().timeIntervalSince1970 * 1000), radix: 36)
        let hex = randomHex(byteCount: 6)
        return "pl-\(ts)-\(hex)"
    }

    private static func randomHex(byteCount: Int) -> String {
        var out = ""
        out.reserveCapacity(byteCount * 2)
        for _ in 0..<byteCount {
            out += String(format: "%02x", UInt8.random(in: 0...255))
        }
        return out
    }
}
