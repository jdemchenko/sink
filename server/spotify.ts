import type { SourceTrack } from './types.ts'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'

/** Soft cap for one import — high enough for large public playlists. */
const PLAYLIST_HARD_CAP = 1000
const META_CONCURRENCY = 32
const B62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

type EmbedEntity = {
  type?: string
  name?: string
  title?: string
  id?: string
  artists?: Array<{ name?: string }>
  subtitle?: string
  duration?: number
  coverArt?: { sources?: Array<{ url?: string }> }
  visualIdentity?: { image?: Array<{ url?: string }> }
  trackList?: Array<{
    uri?: string
    title?: string
    subtitle?: string
    duration?: number
  }>
}

type SpotifyApiTrack = {
  id?: string
  name?: string
  duration_ms?: number
  artists?: Array<{ name?: string }>
  album?: { images?: Array<{ url?: string }> }
  external_urls?: { spotify?: string }
}

type SpMetaTrack = {
  gid?: string
  name?: string
  duration?: number
  artist?: Array<{ name?: string }>
  album?: {
    name?: string
    artist?: Array<{ name?: string }>
    cover_group?: { image?: Array<{ file_id?: string; size?: string }> }
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

function extractNextData(html: string): any {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s)
  if (!m) throw new Error('Не удалось прочитать страницу Spotify.')
  return JSON.parse(m[1])
}

function entityFromNext(data: any): EmbedEntity {
  const entity = data?.props?.pageProps?.state?.data?.entity
  if (!entity) throw new Error('Spotify не отдал данные о релизе. Ссылка должна быть публичной.')
  return entity as EmbedEntity
}

function artwork(entity: EmbedEntity): string | undefined {
  return (
    entity.coverArt?.sources?.at(-1)?.url ||
    entity.visualIdentity?.image?.at(-1)?.url ||
    undefined
  )
}

function embedAccessToken(data: any): string | null {
  const token = data?.props?.pageProps?.state?.settings?.session?.accessToken
  return typeof token === 'string' && token.length > 20 ? token : null
}

function spotifyIdToGid(id: string): string {
  let n = 0n
  for (const c of id) {
    const i = B62.indexOf(c)
    if (i < 0) throw new Error('Некорректный Spotify id')
    n = n * 62n + BigInt(i)
  }
  return n.toString(16).padStart(32, '0')
}

function coverFromMeta(meta: SpMetaTrack): string | undefined {
  const images = meta.album?.cover_group?.image || []
  const preferred =
    images.find((i) => i.size === 'LARGE') ||
    images.find((i) => i.size === 'DEFAULT') ||
    images[0]
  return preferred?.file_id ? `https://i.scdn.co/image/${preferred.file_id}` : undefined
}

async function fetchEmbed(kind: string, id: string): Promise<{ data: any }> {
  const embedUrl = `https://open.spotify.com/embed/${kind}/${id}`
  const res = await fetch(embedUrl, {
    headers: {
      'user-agent': UA,
      'accept-language': 'en-US,en;q=0.9',
      accept: 'text/html',
    },
  })
  if (!res.ok) throw new Error(`Spotify ответил ${res.status}. Попробуй другую публичную ссылку.`)
  const html = await res.text()
  return { data: extractNextData(html) }
}

async function clientCredentialsToken(): Promise<string | null> {
  const id = process.env.SPOTIFY_CLIENT_ID?.trim()
  const secret = process.env.SPOTIFY_CLIENT_SECRET?.trim()
  if (!id || !secret) return null
  const body = new URLSearchParams({ grant_type: 'client_credentials' })
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
    },
    body,
  })
  if (!res.ok) return null
  const data = (await res.json()) as { access_token?: string }
  return data.access_token || null
}

async function resolveAccessToken(embedData?: any): Promise<string | null> {
  const creds = await clientCredentialsToken()
  if (creds) return creds
  if (embedData) return embedAccessToken(embedData)
  // Fresh anonymous token from any public embed page.
  try {
    const { data } = await fetchEmbed('playlist', '37i9dQZF1DXcBWIGoYBM5M')
    return embedAccessToken(data)
  } catch {
    return null
  }
}

async function spotifyApiJson<T>(url: string, token: string, attempt = 0): Promise<T> {
  const res = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      'user-agent': UA,
    },
  })
  if (res.status === 429 && attempt < 2) {
    const retryAfter = Number(res.headers.get('retry-after') || 1)
    await sleep(Math.min(3000, Math.max(300, retryAfter * 1000)))
    return spotifyApiJson(url, token, attempt + 1)
  }
  if (!res.ok) throw new Error(`Spotify API ${res.status}`)
  return (await res.json()) as T
}

function trackFromApi(item: { track?: SpotifyApiTrack | null }, fallbackArt?: string): SourceTrack | null {
  const t = item.track
  if (!t?.id || !t.name) return null
  return {
    sourceId: t.id,
    title: t.name,
    artist: (t.artists || []).map((a) => a.name).filter(Boolean).join(', ') || 'Неизвестный артист',
    durationMs: t.duration_ms,
    artworkUrl: t.album?.images?.[0]?.url || fallbackArt,
    sourceUrl: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
  }
}

/**
 * Embed trackList often only exposes collection-level art.
 * For playlists we omit shared art so enrichSpotifyTracks can fetch per-track covers.
 * For albums, shared release art is correct.
 */
function tracksFromEmbedList(
  entity: EmbedEntity,
  opts?: { sharedArtworkOk?: boolean },
): SourceTrack[] {
  const art = opts?.sharedArtworkOk ? artwork(entity) : undefined
  const list = entity.trackList || []
  return list
    .map((t) => {
      const uri = t.uri || ''
      const trackId = uri.split(':').pop() || ''
      if (!trackId || !t.title) return null
      return {
        sourceId: trackId,
        title: t.title,
        artist: (t.subtitle || 'Неизвестный артист').replace(/\u00a0/g, ' '),
        durationMs: t.duration,
        artworkUrl: art,
        sourceUrl: `https://open.spotify.com/track/${trackId}`,
      } satisfies SourceTrack
    })
    .filter(Boolean) as SourceTrack[]
}

async function fetchAllOfficialTracks(
  kind: 'playlist' | 'album',
  id: string,
  token: string,
  fallbackArt?: string,
): Promise<{ title?: string; tracks: SourceTrack[]; total: number }> {
  let url =
    kind === 'playlist'
      ? `https://api.spotify.com/v1/playlists/${id}/tracks?limit=100&offset=0&market=US`
      : `https://api.spotify.com/v1/albums/${id}/tracks?limit=50&offset=0&market=US`

  let title: string | undefined
  try {
    if (kind === 'playlist') {
      const meta = await spotifyApiJson<{ name?: string }>(
        `https://api.spotify.com/v1/playlists/${id}?fields=name`,
        token,
      )
      title = meta.name
    } else {
      const meta = await spotifyApiJson<{ name?: string }>(
        `https://api.spotify.com/v1/albums/${id}?fields=name`,
        token,
      )
      title = meta.name
    }
  } catch {
    /* pages still useful */
  }

  const tracks: SourceTrack[] = []
  let total = 0
  let pages = 0
  while (url && pages < 40 && tracks.length < PLAYLIST_HARD_CAP) {
    pages += 1
    if (kind === 'playlist') {
      const page = await spotifyApiJson<{
        total?: number
        next?: string | null
        items?: Array<{ track?: SpotifyApiTrack | null }>
      }>(url, token)
      total = page.total ?? total
      for (const item of page.items || []) {
        // Playlists: never fall back to playlist cover — wait for per-track album art / enrich.
        const mapped = trackFromApi(item, undefined)
        if (mapped) tracks.push(mapped)
        if (tracks.length >= PLAYLIST_HARD_CAP) break
      }
      url = page.next || ''
    } else {
      const page = await spotifyApiJson<{
        total?: number
        next?: string | null
        items?: SpotifyApiTrack[]
      }>(url, token)
      total = page.total ?? total
      for (const t of page.items || []) {
        // Albums: release art is a valid shared fallback.
        const mapped = trackFromApi({ track: t }, fallbackArt)
        if (mapped) tracks.push(mapped)
        if (tracks.length >= PLAYLIST_HARD_CAP) break
      }
      url = page.next || ''
    }
    if (url) await sleep(80)
  }
  return { title, tracks, total: total || tracks.length }
}

async function spclientJson<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      'app-platform': 'WebPlayer',
      'user-agent': UA,
    },
  })
  if (!res.ok) throw new Error(`Spotify spclient ${res.status}`)
  return (await res.json()) as T
}

async function fetchTrackMeta(trackId: string, token: string): Promise<SourceTrack | null> {
  try {
    const gid = spotifyIdToGid(trackId)
    const meta = await spclientJson<SpMetaTrack>(
      `https://spclient.wg.spotify.com/metadata/4/track/${gid}`,
      token,
    )
    if (!meta.name) return null
    const artists =
      (meta.artist || []).map((a) => a.name).filter(Boolean).join(', ') ||
      (meta.album?.artist || []).map((a) => a.name).filter(Boolean).join(', ') ||
      'Неизвестный артист'
    return {
      sourceId: trackId,
      title: meta.name,
      artist: artists,
      durationMs: meta.duration,
      artworkUrl: coverFromMeta(meta),
      sourceUrl: `https://open.spotify.com/track/${trackId}`,
    }
  } catch {
    return null
  }
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (true) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i])
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, () => worker())
  await Promise.all(workers)
  return out
}

function needsEnrichment(track: SourceTrack): boolean {
  return !track.title?.trim() || !track.artworkUrl
}

/** Playlist URIs via spclient — metadata filled later in import steps. */
async function fetchViaSpclientPlaylist(
  id: string,
  token: string,
): Promise<{ title?: string; tracks: SourceTrack[]; total: number }> {
  const playlist = await spclientJson<{
    length?: number
    attributes?: { name?: string }
    contents?: { items?: Array<{ uri?: string }> }
  }>(`https://spclient.wg.spotify.com/playlist/v2/playlist/${id}?market=from_token`, token)

  const total = playlist.length || 0
  const ids = (playlist.contents?.items || [])
    .map((i) => i.uri || '')
    .filter((u) => u.startsWith('spotify:track:'))
    .map((u) => u.split(':').pop()!)
    .filter(Boolean)
    .slice(0, PLAYLIST_HARD_CAP)

  const tracks: SourceTrack[] = ids.map((trackId) => ({
    sourceId: trackId,
    title: '',
    artist: '',
    sourceUrl: `https://open.spotify.com/track/${trackId}`,
  }))

  return {
    title: playlist.attributes?.name,
    tracks,
    total: total || tracks.length,
  }
}

/** Fill title/artist/artwork for Spotify rows missing meta or per-track cover. */
export async function enrichSpotifyTracks(tracks: SourceTrack[]): Promise<SourceTrack[]> {
  const pending = tracks.filter(needsEnrichment)
  if (!pending.length) return tracks

  const token = await resolveAccessToken()
  if (!token) return tracks

  const enriched = await mapPool(pending, META_CONCURRENCY, (t) => fetchTrackMeta(t.sourceId, token))
  const byId = new Map<string, SourceTrack>()
  for (const t of enriched) {
    if (t) byId.set(t.sourceId, t)
  }

  return tracks.map((t) => {
    if (!needsEnrichment(t)) return t
    const hit = byId.get(t.sourceId)
    if (!hit) {
      return {
        ...t,
        title: t.title || 'Без названия',
        artist: t.artist || 'Неизвестный артист',
      }
    }
    return {
      ...t,
      title: hit.title || t.title || 'Без названия',
      artist: hit.artist || t.artist || 'Неизвестный артист',
      durationMs: hit.durationMs ?? t.durationMs,
      artworkUrl: hit.artworkUrl || t.artworkUrl,
      sourceUrl: hit.sourceUrl || t.sourceUrl,
    }
  })
}

export async function fetchSpotifyCollection(
  kind: 'track' | 'playlist' | 'album',
  id: string,
): Promise<{ title: string; tracks: SourceTrack[]; truncatedFrom?: number; embedCapped?: boolean }> {
  const { data } = await fetchEmbed(kind, id)
  const entity = entityFromNext(data)
  const collectionTitle = entity.name || entity.title || 'Импорт Spotify'
  const art = artwork(entity)

  if (kind === 'track') {
    const artist =
      entity.artists?.map((a) => a.name).filter(Boolean).join(', ') ||
      entity.subtitle ||
      'Неизвестный артист'
    return {
      title: collectionTitle,
      tracks: [
        {
          sourceId: id,
          title: entity.name || entity.title || 'Без названия',
          artist,
          durationMs: entity.duration,
          artworkUrl: art,
          sourceUrl: `https://open.spotify.com/track/${id}`,
        },
      ],
    }
  }

  const hasClientCreds = Boolean(
    process.env.SPOTIFY_CLIENT_ID?.trim() && process.env.SPOTIFY_CLIENT_SECRET?.trim(),
  )
  const token = (await clientCredentialsToken()) || embedAccessToken(data)

  // Official Web API first only when app credentials exist (anonymous tokens often hit quota).
  if (token && hasClientCreds) {
    try {
      const full = await fetchAllOfficialTracks(kind, id, token, art)
      if (full.tracks.length) {
        return {
          title: full.title || collectionTitle,
          tracks: full.tracks,
          truncatedFrom: full.total > full.tracks.length ? full.total : undefined,
        }
      }
    } catch {
      /* try spclient / embed */
    }
  }

  // spclient playlist dump (full length) — metadata enriched during import steps.
  if (token && kind === 'playlist') {
    try {
      const full = await fetchViaSpclientPlaylist(id, token)
      if (full.tracks.length) {
        return {
          title: full.title || collectionTitle,
          tracks: full.tracks,
          truncatedFrom: full.total > full.tracks.length ? full.total : undefined,
        }
      }
    } catch {
      /* embed fallback */
    }
  }

  // Embed HTML — Spotify hard-caps playlist trackList around 100.
  const tracks = tracksFromEmbedList(entity, { sharedArtworkOk: kind === 'album' })
  if (!tracks.length) throw new Error('В этом плейлисте/альбоме Spotify нет доступных треков.')
  return {
    title: collectionTitle,
    tracks,
    embedCapped: kind === 'playlist' && tracks.length >= 100,
  }
}
