import { sql } from './db.ts'

export type LyricsStatus = 'synced' | 'plain' | 'instrumental' | 'not_found'

export type LyricsResult = {
  status: LyricsStatus
  syncedLyrics: string | null
  plainLyrics: string | null
  source: 'lrclib'
  cached: boolean
  matchedArtist?: string
  matchedTitle?: string
  matchedDurationSec?: number
}

export class LyricsUpstreamError extends Error {
  statusCode: number
  retryAfterSec?: number

  constructor(message: string, statusCode = 503, retryAfterSec?: number) {
    super(message)
    this.name = 'LyricsUpstreamError'
    this.statusCode = statusCode
    this.retryAfterSec = retryAfterSec
  }
}

type LrclibRecord = {
  id?: number
  trackName?: string
  name?: string
  artistName?: string
  albumName?: string
  duration?: number
  instrumental?: boolean
  plainLyrics?: string | null
  syncedLyrics?: string | null
}

type CacheRow = {
  cache_key: string
  status: string
  synced_lyrics: string | null
  plain_lyrics: string | null
  matched_artist: string | null
  matched_title: string | null
  matched_duration_sec: number | null
  source: string
  expires_at: string | Date
}

const LRCLIB_BASE = 'https://lrclib.net'
const USER_AGENT = 'SinkMusic/1.0 (https://github.com/jdemchenko/sink)'
const UPSTREAM_TIMEOUT_MS = 8_000
const HIT_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
const MISS_TTL_MS = 6 * 60 * 60 * 1000 // 6 hours
const MAX_FIELD_LEN = 250

let rateLimitUntilMs = 0
const inFlight = new Map<string, Promise<LyricsResult>>()

function lrclibHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
  }
  const apiKey = process.env.LRCLIB_API_KEY?.trim()
  if (apiKey) headers['Lrclib-Api-Key'] = apiKey
  return headers
}

/** Strip common YouTube / streaming noise while preserving core title & artist. */
export function cleanTrackField(raw: string): string {
  return raw
    .replace(/\s*[[(]\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyric\s+video|lyrics|visualizer|hd|hq|4k|mv|clip|explicit|clean|remaster(?:ed)?(?:\s+\d{4})?|radio\s+edit|album\s+version|original\s+mix)\s*[\])]/gi, ' ')
    .replace(/\s*[[(]\s*(?:feat\.?|ft\.?|featuring|with|prod\.?)\s+[^\])]+[\])]/gi, ' ')
    .replace(/\s+[-–—]\s+(?:remaster(?:ed)?(?:\s+\d{4})?|radio\s+edit|single\s+version|album\s+version|explicit|clean|official\s+(?:video|audio)|mono|stereo).*$/i, '')
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function extractPrimaryArtist(artist: string): string {
  const cleaned = cleanTrackField(artist)
  const parts = cleaned.split(/\s*(?:,|;|\/|\s+&\s+|\s+x\s+|\s+×\s+|\s+и\s+)\s*/i)
  return (parts[0] || cleaned).trim()
}

/** Handle YouTube imports where artist is generic ("YouTube") and title is "Artist - Song". */
export function resolveArtistTitle(rawArtist: string, rawTitle: string): {
  artist: string
  title: string
  cleanArtist: string
  cleanTitle: string
  primaryArtist: string
} {
  let artist = rawArtist.trim().slice(0, MAX_FIELD_LEN)
  let title = rawTitle.trim().slice(0, MAX_FIELD_LEN)

  const genericArtist = !artist || /^(youtube|various artists|unknown|неизвестный исполнитель)$/i.test(artist)
  if (genericArtist) {
    const split = title.match(/^(.+?)\s+[-–—]\s+(.+)$/)
    if (split && split[1] && split[2]) {
      artist = split[1].trim()
      title = split[2].trim()
    }
  }

  const cleanArtist = cleanTrackField(artist) || artist
  const cleanTitle = cleanTrackField(title) || title
  const primaryArtist = extractPrimaryArtist(cleanArtist) || cleanArtist

  return { artist, title, cleanArtist, cleanTitle, primaryArtist }
}

function normalizeForMatch(s: string): string {
  return cleanTrackField(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ё/g, 'е')
    .replace(/[^a-z0-9а-яіїґ\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokenSet(s: string): Set<string> {
  return new Set(
    normalizeForMatch(s)
      .split(' ')
      .filter((t) => t.length > 0),
  )
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const t of a) if (b.has(t)) inter++
  const union = a.size + b.size - inter
  return union > 0 ? inter / union : 0
}

function stringSimilarity(a: string, b: string): number {
  const na = normalizeForMatch(a)
  const nb = normalizeForMatch(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  const jac = jaccard(tokenSet(na), tokenSet(nb))
  if (na.includes(nb) || nb.includes(na)) {
    const ratio = Math.min(na.length, nb.length) / Math.max(na.length, nb.length)
    return Math.max(jac, 0.55 + ratio * 0.4)
  }
  return jac
}

const VARIANT_RE = /\b(remix|live|acoustic|cover|karaoke|instrumental|slowed|sped\s*up|nightcore|8d|reverb|demo|parody)\b/i

function scoreCandidate(
  queryArtist: string,
  queryTitle: string,
  durationSec: number | undefined,
  rec: LrclibRecord,
): number {
  const recTitle = rec.trackName || rec.name || ''
  const recArtist = rec.artistName || ''

  const titleSim = stringSimilarity(queryTitle, recTitle)
  const artistSim = Math.max(
    stringSimilarity(queryArtist, recArtist),
    stringSimilarity(extractPrimaryArtist(queryArtist), extractPrimaryArtist(recArtist)),
  )

  // Both title and artist (when artist is known) must actually resemble the query.
  if (titleSim < 0.55) return -1
  if (normalizeForMatch(queryArtist) && artistSim < 0.45) return -1

  let score = titleSim * 0.55 + artistSim * 0.35

  // Variant mismatch penalty (e.g. avoid picking a remix/cover when original was requested).
  const reqVariant = VARIANT_RE.test(queryTitle)
  const recVariant = VARIANT_RE.test(recTitle)
  if (recVariant && !reqVariant) score -= 0.25

  // Duration closeness bonus / penalty.
  if (durationSec && durationSec > 0 && typeof rec.duration === 'number' && rec.duration > 0) {
    const diff = Math.abs(durationSec - rec.duration)
    if (diff <= 2) score += 0.14
    else if (diff <= 6) score += 0.08
    else if (diff <= 15) score += 0.02
    else if (diff > 45) score -= 0.22
    else if (diff > 25) score -= 0.1
  }

  // Prefer synced LRC lyrics when similarity is strong.
  if (rec.syncedLyrics?.trim()) score += 0.18
  else if (rec.plainLyrics?.trim()) score += 0.04
  else if (rec.instrumental) score += 0.02
  else return -1

  return score
}

export function makeServerCacheKey(artist: string, title: string, durationSec?: number): string {
  const { cleanArtist, cleanTitle } = resolveArtistTitle(artist, title)
  const a = normalizeForMatch(cleanArtist)
  const t = normalizeForMatch(cleanTitle)
  const bucket = durationSec && durationSec > 0 ? Math.round(durationSec / 5) * 5 : 0
  return `${a}|${t}|${bucket}`
}

async function fetchLrclibJson<T>(endpointPath: string, params: Record<string, string>): Promise<T | null> {
  const now = Date.now()
  if (now < rateLimitUntilMs) {
    const wait = Math.max(1, Math.ceil((rateLimitUntilMs - now) / 1000))
    throw new LyricsUpstreamError('Сервис текстов временно ограничивает запросы. Попробуй чуть позже.', 503, wait)
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v) qs.set(k, v)
  }

  let res: Response
  try {
    res = await fetch(`${LRCLIB_BASE}${endpointPath}?${qs.toString()}`, {
      headers: lrclibHeaders(),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
  } catch {
    throw new LyricsUpstreamError('Не удалось связаться с базой текстов.', 503)
  }

  if (res.status === 404) return null

  if (res.status === 429 || res.status === 503) {
    const rawRetry = Number(res.headers.get('retry-after') || '')
    const baseSec = Number.isFinite(rawRetry) && rawRetry > 0 ? Math.min(rawRetry, 60) : 5
    const jitter = 1 + Math.random() * 0.25
    rateLimitUntilMs = Date.now() + Math.round(baseSec * jitter * 1000)
    throw new LyricsUpstreamError(
      'Сервис текстов сейчас перегружен. Попробуй через несколько секунд.',
      503,
      Math.ceil(baseSec),
    )
  }

  if (!res.ok) {
    throw new LyricsUpstreamError('База текстов временно недоступна.', 503)
  }

  const contentType = res.headers.get('content-type') || ''
  if (!contentType.includes('application/json')) return null
  return (await res.json()) as T
}

function recordToResult(rec: LrclibRecord | null, cached: boolean): LyricsResult {
  if (!rec) {
    return {
      status: 'not_found',
      syncedLyrics: null,
      plainLyrics: null,
      source: 'lrclib',
      cached,
    }
  }

  const synced = rec.syncedLyrics?.trim() || null
  const plain = rec.plainLyrics?.trim() || null
  const status: LyricsStatus = synced
    ? 'synced'
    : plain
      ? 'plain'
      : rec.instrumental
        ? 'instrumental'
        : 'not_found'

  return {
    status,
    syncedLyrics: synced,
    plainLyrics: plain,
    source: 'lrclib',
    cached,
    matchedArtist: rec.artistName || undefined,
    matchedTitle: rec.trackName || rec.name || undefined,
    matchedDurationSec: typeof rec.duration === 'number' ? Math.round(rec.duration) : undefined,
  }
}

async function queryLrclib(artist: string, title: string, durationSec?: number): Promise<{
  result: LyricsResult
  lrclibId?: number
}> {
  const { cleanArtist, cleanTitle, primaryArtist } = resolveArtistTitle(artist, title)
  if (!cleanTitle) {
    return { result: recordToResult(null, false) }
  }

  let exactFallback: LrclibRecord | null = null

  // 1. Exact signature match when we have artist + title (+ valid duration).
  if (cleanArtist) {
    const getParams: Record<string, string> = {
      artist_name: cleanArtist,
      track_name: cleanTitle,
    }
    if (durationSec && durationSec >= 1 && durationSec <= 3600) {
      getParams.duration = String(Math.round(durationSec))
    }
    const exact = await fetchLrclibJson<LrclibRecord>('/api/get', getParams)
    if (exact) {
      if (exact.syncedLyrics?.trim() || exact.instrumental) {
        return { result: recordToResult(exact, false), lrclibId: exact.id }
      }
      if (exact.plainLyrics?.trim()) {
        // Keep exact plain match as fallback, but check search in case a synced LRC exists.
        exactFallback = exact
      }
    }
  }

  // 2. Structured search (handles slight duration differences, feat. tags, YouTube edits).
  let candidates: LrclibRecord[] = []
  const search1 = await fetchLrclibJson<LrclibRecord[]>('/api/search', {
    track_name: cleanTitle,
    ...(primaryArtist ? { artist_name: primaryArtist } : {}),
  })
  if (Array.isArray(search1) && search1.length) {
    candidates = search1
  } else if (primaryArtist) {
    // 3. Broad keyword fallback when artist/title formatting differs slightly.
    const search2 = await fetchLrclibJson<LrclibRecord[]>('/api/search', {
      q: `${primaryArtist} ${cleanTitle}`,
    })
    if (Array.isArray(search2) && search2.length) {
      candidates = search2
    }
  }

  if (exactFallback) candidates = [exactFallback, ...candidates]

  let bestRec: LrclibRecord | null = null
  let bestScore = -1
  for (const rec of candidates) {
    const score = scoreCandidate(cleanArtist || primaryArtist, cleanTitle, durationSec, rec)
    if (score > bestScore) {
      bestScore = score
      bestRec = rec
    }
  }

  // Strict threshold prevents bogus lyrics for unrelated / demo tracks.
  if (!bestRec || bestScore < 0.72) {
    if (exactFallback) {
      return { result: recordToResult(exactFallback, false), lrclibId: exactFallback.id }
    }
    return { result: recordToResult(null, false) }
  }

  return { result: recordToResult(bestRec, false), lrclibId: bestRec.id }
}

async function readCache(cacheKey: string): Promise<LyricsResult | null> {
  try {
    const rows = await sql<CacheRow>(
      `select cache_key, status, synced_lyrics, plain_lyrics, matched_artist, matched_title, matched_duration_sec, source, expires_at
       from lyrics_cache
       where cache_key = $1 and expires_at > now()`,
      [cacheKey],
    )
    const row = rows[0]
    if (!row) return null
    const status = (['synced', 'plain', 'instrumental', 'not_found'].includes(row.status)
      ? row.status
      : 'not_found') as LyricsStatus
    return {
      status,
      syncedLyrics: row.synced_lyrics,
      plainLyrics: row.plain_lyrics,
      source: 'lrclib',
      cached: true,
      matchedArtist: row.matched_artist || undefined,
      matchedTitle: row.matched_title || undefined,
      matchedDurationSec: row.matched_duration_sec ?? undefined,
    }
  } catch {
    return null
  }
}

async function writeCache(
  cacheKey: string,
  artist: string,
  title: string,
  durationSec: number | undefined,
  result: LyricsResult,
  lrclibId?: number,
): Promise<void> {
  const ttlMs = result.status === 'not_found' ? MISS_TTL_MS : HIT_TTL_MS
  const expiresAt = new Date(Date.now() + ttlMs).toISOString()
  try {
    await sql(
      `insert into lyrics_cache (
         cache_key, artist, title, duration_sec, status,
         synced_lyrics, plain_lyrics, lrclib_id,
         matched_artist, matched_title, matched_duration_sec,
         source, fetched_at, expires_at
       )
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now(), $13)
       on conflict (cache_key) do update set
         artist = excluded.artist,
         title = excluded.title,
         duration_sec = excluded.duration_sec,
         status = excluded.status,
         synced_lyrics = excluded.synced_lyrics,
         plain_lyrics = excluded.plain_lyrics,
         lrclib_id = excluded.lrclib_id,
         matched_artist = excluded.matched_artist,
         matched_title = excluded.matched_title,
         matched_duration_sec = excluded.matched_duration_sec,
         source = excluded.source,
         fetched_at = now(),
         expires_at = excluded.expires_at`,
      [
        cacheKey,
        artist.slice(0, MAX_FIELD_LEN),
        title.slice(0, MAX_FIELD_LEN),
        durationSec && durationSec > 0 ? Math.round(durationSec) : null,
        result.status,
        result.syncedLyrics,
        result.plainLyrics,
        lrclibId ?? null,
        result.matchedArtist ?? null,
        result.matchedTitle ?? null,
        result.matchedDurationSec ?? null,
        result.source,
        expiresAt,
      ],
    )
  } catch {
    // Non-fatal: lyrics still returned even if cache write fails.
  }
}

export async function lookupLyrics(input: {
  artist: string
  title: string
  durationSec?: number
  refresh?: boolean
}): Promise<LyricsResult> {
  const artist = input.artist.trim().slice(0, MAX_FIELD_LEN)
  const title = input.title.trim().slice(0, MAX_FIELD_LEN)
  const durationSec =
    typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec > 0
      ? Math.min(3600, Math.round(input.durationSec))
      : undefined

  const cacheKey = makeServerCacheKey(artist, title, durationSec)

  if (!input.refresh) {
    const cached = await readCache(cacheKey)
    if (cached) return cached
  }

  const existing = inFlight.get(cacheKey)
  if (existing && !input.refresh) return existing

  const task = (async () => {
    const { result, lrclibId } = await queryLrclib(artist, title, durationSec)
    await writeCache(cacheKey, artist, title, durationSec, result, lrclibId)
    return result
  })()

  inFlight.set(cacheKey, task)
  try {
    return await task
  } finally {
    if (inFlight.get(cacheKey) === task) inFlight.delete(cacheKey)
  }
}
