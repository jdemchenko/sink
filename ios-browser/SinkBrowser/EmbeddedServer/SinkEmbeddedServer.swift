import CryptoKit
import Foundation
import Network

/// Embedded pure-Swift HTTP/1.1 loopback server (`http://127.0.0.1:<port>`) running inside the iOS app.
/// Serves both the bundled Sink SPA (`Bundle.main/SinkWebApp`) and all `/api/*` routes backed by
/// local SQLite (`SinkSQLiteStore`), direct Spotify/Yandex/YouTube fetchers, and LRCLIB lyrics lookup.
/// Zero runtime dependency on `https://sink.apps.grok.bot`.
final class SinkEmbeddedServer: @unchecked Sendable {
    static let shared = SinkEmbeddedServer()
    static let preferredPort: UInt16 = 17821

    private let queue = DispatchQueue(label: "bot.grok.sink.embedded-server", qos: .userInitiated)
    private let stateLock = NSLock()
    private var listener: NWListener?
    private var activePort: UInt16 = SinkEmbeddedServer.preferredPort
    private var isStarting = false
    private var startGeneration: UInt64 = 0
    private var readyWaiters: [() -> Void] = []

    private let store: SinkSQLiteStore
    private let importEngine: SinkImportEngine
    private let webAppRootURL: URL?

    var port: UInt16 {
        stateLock.lock()
        defer { stateLock.unlock() }
        return activePort
    }

    var baseURL: URL {
        URL(string: "http://127.0.0.1:\(port)")!
    }

    init(
        store: SinkSQLiteStore = .shared,
        importEngine: SinkImportEngine = .shared,
        webAppRootURL: URL? = nil
    ) {
        self.store = store
        self.importEngine = importEngine
        self.webAppRootURL = webAppRootURL ?? Self.resolveWebAppRootURL()
    }

    var isRunning: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        if let listener, case .ready = listener.state {
            return true
        }
        return false
    }

    /// Ensures the local loopback server is running without ever blocking the caller thread.
    /// If already ready, `completion` runs synchronously; otherwise it runs on the main queue
    /// as soon as the listener binds (or falls back to an ephemeral loopback port).
    func ensureRunning(completion: (() -> Void)? = nil) {
        var staleListener: NWListener?
        let targetPort: UInt16
        let generation: UInt64

        stateLock.lock()
        if let listener {
            if case .ready = listener.state {
                stateLock.unlock()
                completion?()
                return
            }
            if isStarting {
                if let completion {
                    readyWaiters.append(completion)
                }
                stateLock.unlock()
                return
            }
            // Listener is stale (.waiting / .failed / .cancelled after iOS suspension): tear down and restart.
            staleListener = listener
            self.listener = nil
        } else if isStarting {
            if let completion {
                readyWaiters.append(completion)
            }
            stateLock.unlock()
            return
        }

        isStarting = true
        startGeneration &+= 1
        generation = startGeneration
        if let completion {
            readyWaiters.append(completion)
        }
        targetPort = activePort
        stateLock.unlock()

        staleListener?.cancel()
        startListener(on: targetPort, allowFallback: true, generation: generation)

        // Safety timeout so callers never wait forever if Network.framework stalls in `.waiting`.
        queue.asyncAfter(deadline: .now() + .milliseconds(1500)) { [weak self] in
            self?.finishStartupAttemptIfCurrent(generation: generation, succeeded: false)
        }
    }

    func ensureRunningAsync() async {
        await withCheckedContinuation { continuation in
            ensureRunning {
                continuation.resume()
            }
        }
    }

    func stop() {
        stateLock.lock()
        let current = listener
        listener = nil
        isStarting = false
        startGeneration &+= 1
        let waiters = readyWaiters
        readyWaiters.removeAll()
        stateLock.unlock()
        current?.cancel()
        if !waiters.isEmpty {
            DispatchQueue.main.async {
                waiters.forEach { $0() }
            }
        }
    }

    private func finishStartupAttemptIfCurrent(generation: UInt64, succeeded: Bool) {
        stateLock.lock()
        guard startGeneration == generation else {
            stateLock.unlock()
            return
        }
        if !succeeded && !isStarting {
            stateLock.unlock()
            return
        }
        isStarting = false
        let waiters = readyWaiters
        readyWaiters.removeAll()
        stateLock.unlock()

        if !waiters.isEmpty {
            DispatchQueue.main.async {
                waiters.forEach { $0() }
            }
        }
    }

    private func startListener(
        on desiredPort: UInt16,
        allowFallback: Bool,
        generation: UInt64
    ) {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: NWEndpoint.Host.ipv4(.loopback),
            port: NWEndpoint.Port(rawValue: desiredPort) ?? .any
        )

        do {
            let newListener = try NWListener(using: params)
            newListener.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    self.stateLock.lock()
                    guard self.startGeneration == generation else {
                        self.stateLock.unlock()
                        newListener.cancel()
                        return
                    }
                    if let bound = newListener.port?.rawValue, bound > 0 {
                        self.activePort = bound
                    }
                    self.listener = newListener
                    self.isStarting = false
                    let waiters = self.readyWaiters
                    self.readyWaiters.removeAll()
                    self.stateLock.unlock()

                    if !waiters.isEmpty {
                        DispatchQueue.main.async {
                            waiters.forEach { $0() }
                        }
                    }
                case .waiting:
                    // After iOS background suspension, port 17821 can sit in `.waiting` (e.g. EADDRINUSE)
                    // instead of transitioning to `.failed`. Immediately fall back to an ephemeral port.
                    self.stateLock.lock()
                    let isCurrent = self.startGeneration == generation && self.listener === newListener
                    if isCurrent && allowFallback && desiredPort != 0 {
                        self.listener = nil
                    }
                    self.stateLock.unlock()
                    if isCurrent && allowFallback && desiredPort != 0 {
                        newListener.cancel()
                        self.startListener(on: 0, allowFallback: false, generation: generation)
                    }
                case .failed:
                    self.stateLock.lock()
                    let isCurrent = self.startGeneration == generation
                    if self.listener === newListener {
                        self.listener = nil
                    }
                    self.stateLock.unlock()
                    newListener.cancel()
                    guard isCurrent else { return }
                    if allowFallback && desiredPort != 0 {
                        self.startListener(on: 0, allowFallback: false, generation: generation)
                    } else {
                        self.finishStartupAttemptIfCurrent(generation: generation, succeeded: false)
                    }
                case .cancelled:
                    self.stateLock.lock()
                    let wasActive = self.listener === newListener
                    if wasActive {
                        self.listener = nil
                    }
                    self.stateLock.unlock()
                    if wasActive {
                        self.finishStartupAttemptIfCurrent(generation: generation, succeeded: false)
                    }
                default:
                    break
                }
            }

            newListener.newConnectionHandler = { [weak self] connection in
                self?.handleConnection(connection)
            }

            stateLock.lock()
            guard startGeneration == generation else {
                stateLock.unlock()
                newListener.cancel()
                return
            }
            self.listener = newListener
            stateLock.unlock()
            newListener.start(queue: queue)
        } catch {
            if allowFallback && desiredPort != 0 {
                startListener(on: 0, allowFallback: false, generation: generation)
            } else {
                finishStartupAttemptIfCurrent(generation: generation, succeeded: false)
            }
        }
    }

    // MARK: - HTTP/1.1 Connection Handling

    private struct HTTPRequest {
        let method: String
        let rawTarget: String
        let path: String
        let queryItems: [String: String]
        let headers: [String: String]
        let body: Data
    }

    private struct HTTPResponse {
        let status: Int
        let statusText: String
        let contentType: String
        let body: Data
        let extraHeaders: [String: String]

        static func json(
            _ object: [String: Any],
            status: Int = 200,
            extraHeaders: [String: String] = [:]
        ) -> HTTPResponse {
            let data = (try? JSONSerialization.data(withJSONObject: object, options: []))
                ?? Data(#"{"ok":false,"error":"Serialization error"}"#.utf8)
            return HTTPResponse(
                status: status,
                statusText: Self.reasonPhrase(for: status),
                contentType: "application/json; charset=utf-8",
                body: data,
                extraHeaders: extraHeaders
            )
        }

        static func encodableJSON<T: Encodable>(
            _ value: T,
            status: Int = 200,
            extraHeaders: [String: String] = [:]
        ) -> HTTPResponse {
            let data = (try? JSONEncoder().encode(value))
                ?? Data(#"{"ok":false,"error":"Encoding error"}"#.utf8)
            return HTTPResponse(
                status: status,
                statusText: Self.reasonPhrase(for: status),
                contentType: "application/json; charset=utf-8",
                body: data,
                extraHeaders: extraHeaders
            )
        }

        static func rawJSONData(
            _ data: Data,
            status: Int = 200,
            extraHeaders: [String: String] = [:]
        ) -> HTTPResponse {
            HTTPResponse(
                status: status,
                statusText: Self.reasonPhrase(for: status),
                contentType: "application/json; charset=utf-8",
                body: data,
                extraHeaders: extraHeaders
            )
        }

        static func reasonPhrase(for code: Int) -> String {
            switch code {
            case 200: return "OK"
            case 204: return "No Content"
            case 400: return "Bad Request"
            case 401: return "Unauthorized"
            case 404: return "Not Found"
            case 405: return "Method Not Allowed"
            case 500: return "Internal Server Error"
            case 503: return "Service Unavailable"
            default: return "OK"
            }
        }
    }

    private func handleConnection(_ connection: NWConnection) {
        connection.start(queue: queue)
        receiveRequestBuffer(connection: connection, accumulated: Data())
    }

    private func receiveRequestBuffer(connection: NWConnection, accumulated: Data) {
        let maxRequestBytes = 4 * 1024 * 1024
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self else {
                connection.cancel()
                return
            }
            if error != nil {
                connection.cancel()
                return
            }

            var buffer = accumulated
            if let data { buffer.append(data) }
            if buffer.count > maxRequestBytes {
                self.sendResponse(
                    HTTPResponse.json(["ok": false, "error": "Request too large"], status: 400),
                    over: connection
                )
                return
            }

            if let headerEnd = buffer.range(of: Data("\r\n\r\n".utf8)) {
                let headerData = buffer[..<headerEnd.lowerBound]
                let bodyStart = headerEnd.upperBound
                let contentLength = self.parseContentLength(from: headerData)
                let receivedBodyCount = buffer.count - bodyStart

                if receivedBodyCount >= contentLength || isComplete {
                    let bodyData = buffer.subdata(in: bodyStart..<min(buffer.count, bodyStart + max(0, contentLength)))
                    guard let request = self.parseHTTPRequest(headerData: headerData, bodyData: bodyData) else {
                        self.sendResponse(
                            HTTPResponse.json(["ok": false, "error": "Malformed HTTP request"], status: 400),
                            over: connection
                        )
                        return
                    }
                    Task {
                        let response = await self.route(request)
                        self.sendResponse(response, over: connection)
                    }
                    return
                }
            } else if isComplete {
                connection.cancel()
                return
            }

            self.receiveRequestBuffer(connection: connection, accumulated: buffer)
        }
    }

    private func parseContentLength(from headerData: Data) -> Int {
        guard let text = String(data: headerData, encoding: .utf8) else { return 0 }
        for line in text.components(separatedBy: "\r\n").dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                if name == "content-length" {
                    let val = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                    return Int(val) ?? 0
                }
            }
        }
        return 0
    }

    private func parseHTTPRequest(headerData: Data, bodyData: Data) -> HTTPRequest? {
        guard let headerText = String(data: headerData, encoding: .utf8) else { return nil }
        let lines = headerText.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else { return nil }
        let parts = requestLine.split(separator: " ", omittingEmptySubsequences: true)
        guard parts.count >= 2 else { return nil }

        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1])

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                headers[key] = value
            }
        }

        let comps: URLComponents?
        if rawTarget.lowercased().hasPrefix("http://") || rawTarget.lowercased().hasPrefix("https://") {
            comps = URLComponents(string: rawTarget)
        } else {
            let normalizedTarget = rawTarget.hasPrefix("/") ? rawTarget : "/\(rawTarget)"
            comps = URLComponents(string: "http://127.0.0.1\(normalizedTarget)")
        }
        let path = comps?.path ?? "/"
        var queryItems: [String: String] = [:]
        for item in comps?.queryItems ?? [] {
            queryItems[item.name] = item.value ?? ""
        }

        return HTTPRequest(
            method: method,
            rawTarget: rawTarget,
            path: path,
            queryItems: queryItems,
            headers: headers,
            body: bodyData
        )
    }

    private func sendResponse(_ response: HTTPResponse, over connection: NWConnection) {
        var headerLines = [
            "HTTP/1.1 \(response.status) \(response.statusText)",
            "Content-Type: \(response.contentType)",
            "Content-Length: \(response.body.count)",
            "Connection: close",
            "X-Sink-Runtime: embedded-ios",
        ]
        for (k, v) in response.extraHeaders {
            headerLines.append("\(k): \(v)")
        }
        let headerString = headerLines.joined(separator: "\r\n") + "\r\n\r\n"
        var payload = Data(headerString.utf8)
        payload.append(response.body)

        connection.send(content: payload, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    // MARK: - API & Static Router

    private func route(_ req: HTTPRequest) async -> HTTPResponse {
        if req.method == "OPTIONS" {
            return HTTPResponse(
                status: 204,
                statusText: "No Content",
                contentType: "text/plain",
                body: Data(),
                extraHeaders: [
                    "Access-Control-Allow-Origin": req.headers["origin"] ?? "*",
                    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
                    "Access-Control-Allow-Headers": "Content-Type",
                ]
            )
        }

        if req.path.hasPrefix("/api/") {
            let apiResponse = await routeAPI(req)
            var headers = apiResponse.extraHeaders
            headers["Access-Control-Allow-Origin"] = req.headers["origin"] ?? "*"
            headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
            headers["Access-Control-Allow-Headers"] = "Content-Type"
            headers["Cache-Control"] = "no-store"
            return HTTPResponse(
                status: apiResponse.status,
                statusText: apiResponse.statusText,
                contentType: apiResponse.contentType,
                body: apiResponse.body,
                extraHeaders: headers
            )
        }

        return serveStaticAsset(path: req.path)
    }

    private func routeAPI(_ req: HTTPRequest) async -> HTTPResponse {
        let path = req.path
        let method = req.method

        // 1. Health
        if method == "GET" && path == "/api/health" {
            let tg = telegramSecrets()
            return .json([
                "ok": true,
                "service": "sink",
                "mode": "embedded-ios",
                "phase": "embedded-ios",
                "telegramConfigured": tg != nil,
                "sessionReady": true,
            ])
        }

        // 2. Auth — silent guest fallback by default; optional Telegram via Secrets
        if method == "GET" && path == "/api/auth/config" {
            if let tg = telegramSecrets() {
                return .json([
                    "ok": true,
                    "configured": true,
                    "botUsername": tg.botUsername,
                    "message": NSNull(),
                ])
            }
            return .json([
                "ok": true,
                "configured": false,
                "botUsername": NSNull(),
                "message": NSNull(),
            ])
        }

        if method == "GET" && path == "/api/auth/me" {
            if let raw = await store.getValue(forKey: "sink.local.telegram_user"),
               let data = raw.data(using: .utf8),
               let userObj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                return .json(["ok": true, "user": userObj])
            }
            return .json(["ok": true, "user": NSNull()])
        }

        if method == "POST" && path == "/api/auth/logout" {
            await store.deleteValue(forKey: "sink.local.telegram_user")
            return .json(["ok": true])
        }

        if method == "POST" && path == "/api/auth/telegram" {
            return await handleTelegramLogin(req)
        }

        // 3. On-Device SQLite Library (local + server alias so SPA never hits 401 offline)
        if path == "/api/library/local" || path == "/api/library/server" {
            if method == "GET" {
                let libData = await store.loadLibraryData()
                let libObj = (try? JSONSerialization.jsonObject(with: libData) as? [String: Any])
                    ?? Self.emptyLibraryObject()
                return .json(["ok": true, "library": libObj])
            }
            if method == "PUT" {
                guard let obj = parseJSONObject(req.body) else {
                    return .json(["ok": false, "error": "Некорректный JSON библиотеки"], status: 400)
                }
                let playlists: Any = obj["playlists"] ?? [Any]()
                let tracks: Any = obj["tracks"] ?? [String: Any]()
                let normalized: [String: Any] = ["playlists": playlists, "tracks": tracks]
                if let encoded = try? JSONSerialization.data(withJSONObject: normalized) {
                    await store.saveLibraryData(encoded)
                }
                return .json(["ok": true, "library": normalized])
            }
        }

        if method == "POST" && path == "/api/library/merge" {
            let incoming = parseJSONObject(req.body) ?? Self.emptyLibraryObject()
            let merged = await store.mergeLibraryJSON(incoming)
            return .json([
                "ok": true,
                "library": merged,
                "message": "Локальная библиотека сохранена на устройстве.",
            ])
        }

        // 4. Lyrics Lookup & Offline SQLite Cache (LRCLIB + custom edits)
        if path == "/api/lyrics" {
            if method == "GET" {
                let trackId = req.queryItems["trackId"]
                let title = req.queryItems["title"] ?? ""
                let artist = req.queryItems["artist"] ?? ""
                let duration = req.queryItems["duration"].flatMap { Int($0) }
                let result = await SinkLyricsService.lookup(
                    trackId: trackId,
                    title: title,
                    artist: artist,
                    durationSec: duration,
                    store: store
                )
                return .json([
                    "ok": true,
                    "lyrics": Self.jsonValue(result.lyrics),
                    "source": result.source,
                ])
            }
            if method == "PUT" {
                guard let obj = parseJSONObject(req.body) else {
                    return .json(["ok": false, "error": "Некорректный запрос"], status: 400)
                }
                let trackId = obj["trackId"] as? String
                let title = (obj["title"] as? String) ?? ""
                let artist = (obj["artist"] as? String) ?? ""
                if let normalized = SinkLyricsService.normalizeLyrics(obj["lyrics"] as? String) {
                    await store.saveLyrics(
                        trackId: trackId,
                        title: title,
                        artist: artist,
                        lyrics: normalized,
                        source: "custom"
                    )
                } else {
                    await store.deleteLyrics(trackId: trackId, title: title, artist: artist)
                }
                return .json(["ok": true])
            }
            if method == "DELETE" {
                let trackId = req.queryItems["trackId"]
                let title = req.queryItems["title"] ?? ""
                let artist = req.queryItems["artist"] ?? ""
                await store.deleteLyrics(trackId: trackId, title: title, artist: artist)
                return .json(["ok": true])
            }
        }

        // 5. Progressive URL Import (Spotify / Yandex Music / YouTube)
        if method == "POST" && path == "/api/import/validate" {
            let bodyObj = parseJSONObject(req.body) ?? [:]
            let rawURL = (bodyObj["url"] as? String) ?? ""
            do {
                let resolved = try await SinkURLParser.resolveSourceURL(rawURL)
                let parsed = try SinkURLParser.parseSourceURL(resolved)
                return .json(["ok": true, "parsed": parsed.jsonDictionary])
            } catch {
                let msg = (error as? SinkServerError)?.message ?? error.localizedDescription
                return .json(["ok": false, "error": msg], status: 400)
            }
        }

        if method == "POST" && path == "/api/import/url" {
            let bodyObj = parseJSONObject(req.body) ?? [:]
            let rawURL = (bodyObj["url"] as? String) ?? ""
            let playlistName = bodyObj["playlistName"] as? String
            do {
                let job = try await importEngine.startImport(url: rawURL, playlistName: playlistName)
                return .encodableJSON(ImportJobEnvelope(ok: true, job: job))
            } catch {
                let msg = (error as? SinkServerError)?.message ?? error.localizedDescription
                return .json(["ok": false, "error": msg], status: 400)
            }
        }

        if path.hasPrefix("/api/import/jobs/") {
            let remainder = String(path.dropFirst("/api/import/jobs/".count))
            if method == "POST" && remainder.hasSuffix("/step") {
                let jobId = String(remainder.dropLast("/step".count))
                do {
                    let job = try await importEngine.stepImport(jobId: jobId)
                    return .encodableJSON(ImportJobEnvelope(ok: true, job: job))
                } catch {
                    let msg = (error as? SinkServerError)?.message ?? error.localizedDescription
                    return .json(["ok": false, "error": msg], status: 400)
                }
            }
            if method == "GET" && !remainder.contains("/") {
                if let job = await importEngine.getJob(id: remainder) {
                    return .encodableJSON(ImportJobEnvelope(ok: true, job: job))
                }
                return .json(["ok": false, "error": "Задача не найдена"], status: 404)
            }
        }

        // 6. Runtime Embeddable YouTube Alternative Lookup (recovers already-imported tracks whose
        //    original YouTube videoId has embedding disabled by uploader / Content ID).
        if method == "POST" && path == "/api/tracks/resolve-embed" {
            let bodyObj = parseJSONObject(req.body) ?? [:]
            let title = ((bodyObj["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let artist = ((bodyObj["artist"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let currentVideoId = ((bodyObj["videoId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let rawExclude = (bodyObj["excludeVideoIds"] as? [String]) ?? []
            var excludeSet = Set(rawExclude.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
            if !currentVideoId.isEmpty {
                excludeSet.insert(currentVideoId)
            }
            guard !title.isEmpty else {
                return .json(["ok": false, "error": "Не указано название трека"], status: 400)
            }
            let inspectedCurrent = !currentVideoId.isEmpty
                ? await SinkSourceFetchers.inspectYouTubeVideo(videoId: currentVideoId)
                : nil
            if let alt = await SinkSourceFetchers.findEmbeddableAlternative(
                title: title,
                artist: artist,
                excludeVideoIds: excludeSet,
                durationMs: inspectedCurrent?.durationMs
            ) {
                let payload: [String: Any] = [
                    "ok": true,
                    "youtubeVideoId": alt.youtubeVideoId,
                    "youtubeTitle": alt.youtubeTitle,
                    "durationSec": alt.durationSec,
                    "artworkUrl": alt.artworkUrl,
                    "ageRestricted": inspectedCurrent?.isAgeRestricted ?? false,
                ]
                return .json(payload)
            }
            var missPayload: [String: Any] = [
                "ok": false,
                "ageRestricted": inspectedCurrent?.isAgeRestricted ?? false,
                "error": inspectedCurrent?.isAgeRestricted == true
                    ? "Трек 18+ требует входа в аккаунт YouTube"
                    : "Встраиваемая версия на YouTube не найдена",
            ]
            if let reason = inspectedCurrent?.reason {
                missPayload["reason"] = reason
            }
            return .json(missPayload, status: 200)
        }

        return .json(["ok": false, "error": "Маршрут не найден"], status: 404)
    }

    // MARK: - Optional Telegram Login Verification via Local Secrets

    private struct TelegramSecrets {
        let botToken: String
        let botUsername: String
    }

    private func telegramSecrets() -> TelegramSecrets? {
        let info = Bundle.main.infoDictionary
        let env = ProcessInfo.processInfo.environment
        let token = (env["TELEGRAM_BOT_TOKEN"] ?? (info?["SINK_TELEGRAM_BOT_TOKEN"] as? String) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let username = (env["TELEGRAM_BOT_USERNAME"] ?? (info?["SINK_TELEGRAM_BOT_USERNAME"] as? String) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "@", with: "")
        guard !token.isEmpty, !username.isEmpty else { return nil }
        return TelegramSecrets(botToken: token, botUsername: username)
    }

    private func handleTelegramLogin(_ req: HTTPRequest) async -> HTTPResponse {
        guard let secrets = telegramSecrets() else {
            return .json(
                ["ok": false, "error": "В локальном режиме Telegram не настроен — библиотека сохраняется на устройстве без входа."],
                status: 503
            )
        }
        guard let payload = parseJSONObject(req.body),
              let providedHash = (payload["hash"] as? String)?.lowercased(),
              let idNum = payload["id"] as? Int
        else {
            return .json(["ok": false, "error": "Некорректные данные Telegram Login."], status: 401)
        }

        let checkString = payload
            .filter { $0.key != "hash" }
            .map { "\($0.key)=\($0.value)" }
            .sorted()
            .joined(separator: "\n")

        let secretKey = SHA256.hash(data: Data(secrets.botToken.utf8))
        let hmac = HMAC<SHA256>.authenticationCode(
            for: Data(checkString.utf8),
            using: SymmetricKey(data: secretKey)
        )
        let computedHex = hmac.map { String(format: "%02x", $0) }.joined()
        guard computedHex == providedHash else {
            return .json(["ok": false, "error": "Подпись Telegram не прошла проверку."], status: 401)
        }

        let firstName = (payload["first_name"] as? String) ?? "Telegram"
        let lastName = payload["last_name"] as? String
        let username = payload["username"] as? String
        let photoUrl = payload["photo_url"] as? String
        let displayName = [firstName, lastName].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")

        var userObj: [String: Any] = [
            "telegramId": idNum,
            "firstName": firstName,
            "displayName": displayName.isEmpty ? firstName : displayName,
        ]
        if let lastName { userObj["lastName"] = lastName }
        if let username { userObj["username"] = username }
        if let photoUrl { userObj["photoUrl"] = photoUrl }

        if let userData = try? JSONSerialization.data(withJSONObject: userObj),
           let userJSON = String(data: userData, encoding: .utf8) {
            await store.setValue(userJSON, forKey: "sink.local.telegram_user")
        }

        let libData = await store.loadLibraryData()
        let libObj = (try? JSONSerialization.jsonObject(with: libData) as? [String: Any])
            ?? Self.emptyLibraryObject()
        return .json(["ok": true, "user": userObj, "library": libObj])
    }

    // MARK: - Static SPA Assets

    private func serveStaticAsset(path: String) -> HTTPResponse {
        guard let root = webAppRootURL else {
            return HTTPResponse(
                status: 500,
                statusText: "Internal Server Error",
                contentType: "text/plain; charset=utf-8",
                body: Data("Bundled SinkWebApp resources not found.".utf8),
                extraHeaders: [:]
            )
        }

        let decodedPath = path.removingPercentEncoding ?? path
        let relative = decodedPath.hasPrefix("/") ? String(decodedPath.dropFirst()) : decodedPath
        let fm = FileManager.default

        if !relative.isEmpty {
            let candidate = root.appendingPathComponent(relative).standardizedFileURL
            if candidate.path.hasPrefix(root.standardizedFileURL.path) {
                var isDir: ObjCBool = false
                if fm.fileExists(atPath: candidate.path, isDirectory: &isDir), !isDir.boolValue,
                   let data = try? Data(contentsOf: candidate) {
                    return HTTPResponse(
                        status: 200,
                        statusText: "OK",
                        contentType: Self.mimeType(for: candidate.pathExtension),
                        body: data,
                        extraHeaders: [
                            "Cache-Control": candidate.path.contains("/assets/")
                                ? "public, max-age=31536000, immutable"
                                : "no-cache",
                        ]
                    )
                }
            }
        }

        // SPA fallback for React Router routes (/app/library, /app/import, /app/queue, /login, etc.)
        let indexURL = root.appendingPathComponent("index.html")
        if let html = try? Data(contentsOf: indexURL) {
            return HTTPResponse(
                status: 200,
                statusText: "OK",
                contentType: "text/html; charset=utf-8",
                body: html,
                extraHeaders: [
                    "Cache-Control": "no-cache",
                    "Referrer-Policy": "strict-origin-when-cross-origin",
                ]
            )
        }

        return HTTPResponse(
            status: 404,
            statusText: "Not Found",
            contentType: "text/plain; charset=utf-8",
            body: Data("Not Found".utf8),
            extraHeaders: [:]
        )
    }

    private static func resolveWebAppRootURL() -> URL? {
        if let url = Bundle.main.resourceURL?.appendingPathComponent("SinkWebApp", isDirectory: true),
           FileManager.default.fileExists(atPath: url.appendingPathComponent("index.html").path) {
            return url
        }
        if let indexURL = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "SinkWebApp") {
            return indexURL.deletingLastPathComponent()
        }
        return nil
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "ico": return "image/x-icon"
        case "json": return "application/json; charset=utf-8"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        default: return "application/octet-stream"
        }
    }

    private struct ImportJobEnvelope: Encodable {
        let ok: Bool
        let job: SinkPublicImportJob
    }

    private static func jsonValue<T>(_ value: T?) -> Any {
        if let value {
            return value
        }
        return NSNull()
    }

    private static func emptyLibraryObject() -> [String: Any] {
        ["playlists": [Any](), "tracks": [String: Any]()]
    }

    private func parseJSONObject(_ data: Data) -> [String: Any]? {
        guard !data.isEmpty else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }
}
