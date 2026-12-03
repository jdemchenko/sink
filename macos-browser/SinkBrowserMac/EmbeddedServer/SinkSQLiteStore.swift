import Foundation
import SQLite3

/// Thread-safe on-device SQLite persistence (`Application Support/SinkBrowserMac/sink.sqlite3`).
/// Stores the Sink library backup, progressive import jobs, lyrics cache (LRCLIB + custom edits),
/// and optional local user/session records so Sink runs 100% locally without any cloud backend.
actor SinkSQLiteStore {
    static let shared = SinkSQLiteStore()

    private static let sqliteTransient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    private var db: OpaquePointer?

    struct LyricsCacheEntry: Sendable {
        let lyrics: String
        let source: String
    }

    init(databaseURL: URL? = nil) {
        let url = databaseURL ?? Self.defaultDatabaseURL()
        do {
            try FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
        } catch {
            print("[SinkSQLiteStore] Directory creation failed: \(error)")
        }

        var handle: OpaquePointer?
        if sqlite3_open_v2(
            url.path,
            &handle,
            SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX,
            nil
        ) == SQLITE_OK {
            self.db = handle
            Self.configureSchema(handle)
        } else {
            if let handle { sqlite3_close(handle) }
            print("[SinkSQLiteStore] Failed to open SQLite database at \(url.path)")
        }
    }

    deinit {
        if let db {
            sqlite3_close(db)
        }
    }

    private static func defaultDatabaseURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("SinkBrowserMac", isDirectory: true)
            .appendingPathComponent("sink.sqlite3")
    }

    private static func configureSchema(_ db: OpaquePointer?) {
        guard let db else { return }
        let sql = """
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;

        CREATE TABLE IF NOT EXISTS kv_store (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS import_jobs (
            id TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            updated_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS lyrics_cache (
            cache_key TEXT PRIMARY KEY,
            track_id TEXT,
            title TEXT NOT NULL,
            artist TEXT NOT NULL,
            lyrics TEXT NOT NULL,
            source TEXT NOT NULL,
            updated_at REAL NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_lyrics_track_id ON lyrics_cache(track_id);
        """
        var errMsg: UnsafeMutablePointer<CChar>?
        if sqlite3_exec(db, sql, nil, nil, &errMsg) != SQLITE_OK {
            if let errMsg {
                print("[SinkSQLiteStore] Schema error: \(String(cString: errMsg))")
                sqlite3_free(errMsg)
            }
        }
    }

    // MARK: - Generic Key-Value (Library & Local Sessions)

    func getValue(forKey key: String) -> String? {
        guard let db else { return nil }
        let sql = "SELECT value FROM kv_store WHERE key = ? LIMIT 1;"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, key, -1, Self.sqliteTransient)
        guard sqlite3_step(stmt) == SQLITE_ROW, let cStr = sqlite3_column_text(stmt, 0) else {
            return nil
        }
        return String(cString: cStr)
    }

    func setValue(_ value: String, forKey key: String) {
        guard let db else { return }
        let sql = """
        INSERT INTO kv_store (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, key, -1, Self.sqliteTransient)
        sqlite3_bind_text(stmt, 2, value, -1, Self.sqliteTransient)
        sqlite3_bind_double(stmt, 3, Date().timeIntervalSince1970)
        _ = sqlite3_step(stmt)
    }

    func deleteValue(forKey key: String) {
        guard let db else { return }
        let sql = "DELETE FROM kv_store WHERE key = ?;"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, key, -1, Self.sqliteTransient)
        _ = sqlite3_step(stmt)
    }

    // MARK: - Library JSON Persistence

    private static let libraryKey = "sink.library.v1"

    func loadLibraryData() -> Data {
        if let raw = getValue(forKey: Self.libraryKey), let data = raw.data(using: .utf8) {
            return data
        }
        return Data(#"{"playlists":[],"tracks":{}}"#.utf8)
    }

    func saveLibraryData(_ data: Data) {
        guard let raw = String(data: data, encoding: .utf8) else { return }
        setValue(raw, forKey: Self.libraryKey)
    }

    func mergeLibraryJSON(_ incomingObj: [String: Any]) -> [String: Any] {
        let existingData = loadLibraryData()
        let existingObj = (try? JSONSerialization.jsonObject(with: existingData) as? [String: Any])
            ?? ["playlists": [Any](), "tracks": [String: Any]()]

        var mergedTracks = (existingObj["tracks"] as? [String: Any]) ?? [:]
        if let incomingTracks = incomingObj["tracks"] as? [String: Any] {
            for (k, v) in incomingTracks {
                mergedTracks[k] = v
            }
        }

        var mergedPlaylists = (existingObj["playlists"] as? [[String: Any]]) ?? []
        var existingIds = Set(mergedPlaylists.compactMap { $0["id"] as? String })
        if let incomingPlaylists = incomingObj["playlists"] as? [[String: Any]] {
            for pl in incomingPlaylists {
                if let id = pl["id"] as? String, !existingIds.contains(id) {
                    mergedPlaylists.append(pl)
                    existingIds.insert(id)
                }
            }
        }

        let merged: [String: Any] = [
            "playlists": mergedPlaylists,
            "tracks": mergedTracks,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: merged) {
            saveLibraryData(data)
        }
        return merged
    }

    // MARK: - Import Jobs

    func saveImportJobJSON(_ json: String, id: String) {
        guard let db else { return }
        let sql = """
        INSERT INTO import_jobs (id, payload, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at;
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, id, -1, Self.sqliteTransient)
        sqlite3_bind_text(stmt, 2, json, -1, Self.sqliteTransient)
        sqlite3_bind_double(stmt, 3, Date().timeIntervalSince1970)
        _ = sqlite3_step(stmt)

        // Keep DB tidy: prune old jobs beyond the most recent 60
        let prune = """
        DELETE FROM import_jobs WHERE id NOT IN (
            SELECT id FROM import_jobs ORDER BY updated_at DESC LIMIT 60
        );
        """
        _ = sqlite3_exec(db, prune, nil, nil, nil)
    }

    func loadImportJobJSON(id: String) -> String? {
        guard let db else { return nil }
        let sql = "SELECT payload FROM import_jobs WHERE id = ? LIMIT 1;"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, id, -1, Self.sqliteTransient)
        guard sqlite3_step(stmt) == SQLITE_ROW, let cStr = sqlite3_column_text(stmt, 0) else {
            return nil
        }
        return String(cString: cStr)
    }

    /// Returns the most recently updated import job payload (used to auto-resume interrupted imports).
    func loadLatestImportJobJSON() -> String? {
        guard let db else { return nil }
        let sql = "SELECT payload FROM import_jobs ORDER BY updated_at DESC LIMIT 1;"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(stmt) }

        guard sqlite3_step(stmt) == SQLITE_ROW, let cStr = sqlite3_column_text(stmt, 0) else {
            return nil
        }
        return String(cString: cStr)
    }

    // MARK: - Lyrics Cache

    static func lyricsCacheKey(title: String, artist: String) -> String {
        let normTitle = title.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        let normArtist = artist.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(normArtist)::\(normTitle)"
    }

    func lookupLyrics(trackId: String?, title: String, artist: String) -> LyricsCacheEntry? {
        guard let db else { return nil }
        let key = Self.lyricsCacheKey(title: title, artist: artist)

        if let trackId, !trackId.isEmpty {
            let byTrackSQL = "SELECT lyrics, source FROM lyrics_cache WHERE track_id = ? LIMIT 1;"
            var stmt: OpaquePointer?
            if sqlite3_prepare_v2(db, byTrackSQL, -1, &stmt, nil) == SQLITE_OK {
                defer { sqlite3_finalize(stmt) }
                sqlite3_bind_text(stmt, 1, trackId, -1, Self.sqliteTransient)
                if sqlite3_step(stmt) == SQLITE_ROW,
                   let lPtr = sqlite3_column_text(stmt, 0),
                   let sPtr = sqlite3_column_text(stmt, 1) {
                    return LyricsCacheEntry(
                        lyrics: String(cString: lPtr),
                        source: String(cString: sPtr)
                    )
                }
            }
        }

        let byKeySQL = "SELECT lyrics, source FROM lyrics_cache WHERE cache_key = ? LIMIT 1;"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, byKeySQL, -1, &stmt, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, key, -1, Self.sqliteTransient)
        guard sqlite3_step(stmt) == SQLITE_ROW,
              let lPtr = sqlite3_column_text(stmt, 0),
              let sPtr = sqlite3_column_text(stmt, 1)
        else { return nil }

        return LyricsCacheEntry(
            lyrics: String(cString: lPtr),
            source: String(cString: sPtr)
        )
    }

    func saveLyrics(trackId: String?, title: String, artist: String, lyrics: String, source: String) {
        guard let db else { return }
        let key = Self.lyricsCacheKey(title: title, artist: artist)
        let sql = """
        INSERT INTO lyrics_cache (cache_key, track_id, title, artist, lyrics, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
            track_id = COALESCE(excluded.track_id, lyrics_cache.track_id),
            lyrics = excluded.lyrics,
            source = excluded.source,
            updated_at = excluded.updated_at;
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, key, -1, Self.sqliteTransient)
        if let trackId, !trackId.isEmpty {
            sqlite3_bind_text(stmt, 2, trackId, -1, Self.sqliteTransient)
        } else {
            sqlite3_bind_null(stmt, 2)
        }
        sqlite3_bind_text(stmt, 3, title, -1, Self.sqliteTransient)
        sqlite3_bind_text(stmt, 4, artist, -1, Self.sqliteTransient)
        sqlite3_bind_text(stmt, 5, lyrics, -1, Self.sqliteTransient)
        sqlite3_bind_text(stmt, 6, source, -1, Self.sqliteTransient)
        sqlite3_bind_double(stmt, 7, Date().timeIntervalSince1970)
        _ = sqlite3_step(stmt)
    }

    func deleteLyrics(trackId: String?, title: String, artist: String) {
        guard let db else { return }
        let key = Self.lyricsCacheKey(title: title, artist: artist)
        let sql = "DELETE FROM lyrics_cache WHERE cache_key = ? OR (track_id IS NOT NULL AND track_id = ?);"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, key, -1, Self.sqliteTransient)
        sqlite3_bind_text(stmt, 2, trackId ?? "", -1, Self.sqliteTransient)
        _ = sqlite3_step(stmt)
    }
}
