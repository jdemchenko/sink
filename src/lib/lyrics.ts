export const MAX_LYRICS_LENGTH = 20_000

export type LyricsLookupStatus = 'synced' | 'plain' | 'instrumental' | 'not_found'

export type LyricsLookupResult = {
  status: LyricsLookupStatus
  syncedLyrics: string | null
  plainLyrics: string | null
  source: 'lrclib'
  matchedArtist?: string
  matchedTitle?: string
  matchedDurationSec?: number
}

export type LrcLine = {
  timeSec: number
  endSec?: number
  text: string
}

type CacheEntry = {
  result: LyricsLookupResult
  expiresAt: number
  touchedAt: number
}

const LYRICS_CACHE_KEY = 'sink.lyrics.cache.v1'
const HIT_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MISS_TTL_MS = 6 * 60 * 60 * 1000
const MAX_CACHE_ENTRIES = 200

const memoryCache = new Map<string, CacheEntry>()
let hydratedFromStorage = false

function stripControlChars(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code === 9 || code === 10 || (code >= 32 && code !== 127)) {
      out += input[i]
    }
  }
  return out
}

/** Normalize user-entered lyrics (plain text or LRC): unify newlines, strip control chars, cap length. */
export function normalizeLyrics(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = stripControlChars(value.replace(/\r\n?/g, '\n')).trim()
  if (!cleaned) return undefined
  return cleaned.length > MAX_LYRICS_LENGTH ? cleaned.slice(0, MAX_LYRICS_LENGTH).trimEnd() : cleaned
}

const TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
const OFFSET_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i
const META_TAG_RE = /^\[(ar|ti|al|au|by|length|re|ve):.*\]$/i

/** Parse standard LRC synced lyrics into chronologically sorted lines. */
export function parseLrc(raw: string | null | undefined): LrcLine[] {
  if (!raw) return []
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  let offsetSec = 0

  type RawEntry = { timeSec: number; text: string }
  const entries: RawEntry[] = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    const offsetMatch = trimmed.match(OFFSET_RE)
    if (offsetMatch) {
      const ms = Number(offsetMatch[1])
      if (Number.isFinite(ms)) offsetSec = ms / 1000
      continue
    }
    if (META_TAG_RE.test(trimmed)) continue

    TIMESTAMP_RE.lastIndex = 0
    const times: number[] = []
    let match: RegExpExecArray | null
    while ((match = TIMESTAMP_RE.exec(trimmed)) !== null) {
      const min = Number(match[1])
      const sec = Number(match[2])
      const fracRaw = match[3] || ''
      const frac = fracRaw
        ? Number(fracRaw) / (fracRaw.length === 1 ? 10 : fracRaw.length === 2 ? 100 : 1000)
        : 0
      if (Number.isFinite(min) && Number.isFinite(sec) && Number.isFinite(frac)) {
        times.push(min * 60 + sec + frac)
      }
    }

    if (!times.length) continue
    const text = trimmed.replace(TIMESTAMP_RE, '').trim()
    for (const t of times) {
      entries.push({ timeSec: Math.max(0, t - offsetSec), text })
    }
  }

  entries.sort((a, b) => a.timeSec - b.timeSec)

  const out: LrcLine[] = []
  for (const entry of entries) {
    if (!entry.text) {
      // Blank timestamp marks the end of the preceding lyric line (e.g. instrumental break / outro).
      const prev = out[out.length - 1]
      if (prev && prev.endSec === undefined && entry.timeSec > prev.timeSec) {
        prev.endSec = entry.timeSec
      }
      continue
    }
    out.push({ timeSec: entry.timeSec, text: entry.text })
  }

  return out
}

export function isLrcText(raw: string | null | undefined): boolean {
  return parseLrc(raw).length >= 2
}

/**
 * Find the currently highlighted karaoke line index (`activeIndex`, or -1 in intro/instrumental gap)
 * and the nearest line to keep centered in the scroll viewport (`scrollIndex`).
 */
export function findKaraokeLine(
  lines: LrcLine[],
  positionSec: number,
  leadSec = 0.14,
): { activeIndex: number; scrollIndex: number } {
  if (!lines.length || !Number.isFinite(positionSec)) {
    return { activeIndex: -1, scrollIndex: -1 }
  }
  const target = positionSec + leadSec
  if (target < lines[0]!.timeSec) {
    return { activeIndex: -1, scrollIndex: -1 }
  }

  let lo = 0
  let hi = lines.length - 1
  let idx = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid]!.timeSec <= target) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  const current = lines[idx]!
  const inGap = current.endSec !== undefined && positionSec > current.endSec + 0.1
  return {
    activeIndex: inGap ? -1 : idx,
    scrollIndex: idx,
  }
}

export function makeTrackLyricsKey(track: {
  artist: string
  title: string
  durationSec?: number
}): string {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .trim()
  const bucket = track.durationSec && track.durationSec > 0 ? Math.round(track.durationSec / 5) * 5 : 0
  return `${norm(track.artist)}|${norm(track.title)}|${bucket}`
}

function hydrateCache(): void {
  if (hydratedFromStorage) return
  hydratedFromStorage = true
  if (typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(LYRICS_CACHE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>
    const now = Date.now()
    for (const [k, entry] of Object.entries(parsed || {})) {
      if (entry && entry.result && typeof entry.expiresAt === 'number' && entry.expiresAt > now) {
        memoryCache.set(k, entry)
      }
    }
  } catch {
    // Ignore corrupt localStorage cache
  }
}

function persistCache(): void {
  if (typeof localStorage === 'undefined') return
  try {
    const now = Date.now()
    const valid = [...memoryCache.entries()]
      .filter(([, entry]) => entry.expiresAt > now)
      .sort((a, b) => b[1].touchedAt - a[1].touchedAt)
      .slice(0, MAX_CACHE_ENTRIES)

    memoryCache.clear()
    const obj: Record<string, CacheEntry> = {}
    for (const [k, v] of valid) {
      memoryCache.set(k, v)
      obj[k] = v
    }
    localStorage.setItem(LYRICS_CACHE_KEY, JSON.stringify(obj))
  } catch {
    // Ignore quota errors
  }
}

export function readCachedLyrics(track: {
  artist: string
  title: string
  durationSec?: number
}): LyricsLookupResult | null {
  hydrateCache()
  const key = makeTrackLyricsKey(track)
  const entry = memoryCache.get(key)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    memoryCache.delete(key)
    return null
  }
  entry.touchedAt = Date.now()
  return entry.result
}

export function writeCachedLyrics(
  track: { artist: string; title: string; durationSec?: number },
  result: LyricsLookupResult,
): void {
  hydrateCache()
  const key = makeTrackLyricsKey(track)
  const ttl = result.status === 'not_found' ? MISS_TTL_MS : HIT_TTL_MS
  const now = Date.now()
  memoryCache.set(key, {
    result,
    expiresAt: now + ttl,
    touchedAt: now,
  })
  persistCache()
}

export function hasCachedTextLyrics(track: {
  artist: string
  title: string
  durationSec?: number
}): boolean {
  const hit = readCachedLyrics(track)
  return Boolean(hit && (hit.status === 'synced' || hit.status === 'plain'))
}
