const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'

const YT_CONTEXT = {
  client: {
    clientName: 'WEB',
    clientVersion: '2.20241126.01.00',
    hl: 'en',
    gl: 'US',
  },
}

export type YoutubeSearchHit = {
  videoId: string
  title: string
  channel: string
  lengthText?: string
}

export async function searchYoutube(query: string, limit = 6): Promise<YoutubeSearchHit[]> {
  const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': UA,
    },
    body: JSON.stringify({ context: YT_CONTEXT, query }),
  })
  if (!res.ok) throw new Error(`Поиск YouTube недоступен (${res.status}).`)
  const data = await res.json()
  return extractSearchHits(data, limit)
}

function extractSearchHits(data: unknown, limit: number): YoutubeSearchHit[] {
  const hits: YoutubeSearchHit[] = []
  const seen = new Set<string>()

  walk(data, (obj) => {
    if (hits.length >= limit) return
    const videoId = obj.videoId
    const title = obj.title?.runs?.[0]?.text || obj.title?.simpleText
    if (typeof videoId !== 'string' || videoId.length !== 11 || !title) return
    if (seen.has(videoId)) return
    const channel =
      obj.ownerText?.runs?.[0]?.text ||
      obj.shortBylineText?.runs?.[0]?.text ||
      obj.longBylineText?.runs?.[0]?.text ||
      ''
    const lengthText = obj.lengthText?.simpleText || obj.lengthText?.runs?.[0]?.text
    seen.add(videoId)
    hits.push({ videoId, title: String(title), channel: String(channel), lengthText })
  })

  return hits
}

function walk(node: unknown, visit: (obj: any) => void) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
    return
  }
  const obj = node as Record<string, unknown>
  if ('videoId' in obj && ('title' in obj || 'lengthText' in obj || 'ownerText' in obj)) {
    visit(obj)
  }
  for (const value of Object.values(obj)) walk(value, visit)
}

export async function fetchYoutubeVideo(videoId: string): Promise<{
  title: string
  tracks: Array<{ sourceId: string; title: string; artist: string; durationMs?: number; sourceUrl?: string }>
}> {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`
  try {
    const oembed = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
      { headers: { 'user-agent': UA, accept: 'application/json' } },
    )
    if (oembed.ok) {
      const data = (await oembed.json()) as { title?: string; author_name?: string }
      const title = data.title?.trim() || 'Видео YouTube'
      return {
        title,
        tracks: [
          {
            sourceId: videoId,
            title,
            artist: data.author_name?.trim() || 'YouTube',
            sourceUrl: watchUrl,
          },
        ],
      }
    }
  } catch {
    /* fall through to player */
  }

  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': UA,
    },
    body: JSON.stringify({ context: YT_CONTEXT, videoId }),
  })
  if (!res.ok) throw new Error(`Не удалось открыть видео YouTube (${res.status}).`)
  const data = await res.json()
  const title =
    data?.videoDetails?.title ||
    data?.microformat?.playerMicroformatRenderer?.title?.simpleText ||
    'Видео YouTube'
  const artist =
    data?.videoDetails?.author ||
    data?.microformat?.playerMicroformatRenderer?.ownerChannelName ||
    'YouTube'
  const lengthSec = Number(data?.videoDetails?.lengthSeconds || 0)
  return {
    title,
    tracks: [
      {
        sourceId: videoId,
        title: String(title),
        artist: String(artist),
        durationMs: lengthSec > 0 ? lengthSec * 1000 : undefined,
        sourceUrl: watchUrl,
      },
    ],
  }
}

export async function fetchYoutubePlaylist(playlistId: string): Promise<{
  title: string
  tracks: Array<{ sourceId: string; title: string; artist: string; durationMs?: number; sourceUrl?: string }>
}> {
  const res = await fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': UA,
    },
    body: JSON.stringify({
      context: YT_CONTEXT,
      browseId: `VL${playlistId}`,
    }),
  })
  if (!res.ok) throw new Error(`Не удалось открыть плейлист YouTube (${res.status}).`)
  const data = await res.json()
  const title =
    data?.metadata?.playlistMetadataRenderer?.title ||
    data?.header?.playlistHeaderRenderer?.title?.simpleText ||
    'Плейлист YouTube'

  const tracks: Array<{
    sourceId: string
    title: string
    artist: string
    durationMs?: number
    sourceUrl?: string
  }> = []
  const seen = new Set<string>()

  collectLockupTracks(data, tracks, seen)

  // Fallback: legacy playlistVideoRenderer
  if (!tracks.length) {
    walk(data, (obj) => {
      const videoId = obj.videoId
      const t = obj.title?.runs?.[0]?.text || obj.title?.simpleText
      if (typeof videoId !== 'string' || videoId.length !== 11 || !t) return
      if (seen.has(videoId)) return
      const artist =
        obj.shortBylineText?.runs?.[0]?.text ||
        obj.longBylineText?.runs?.[0]?.text ||
        'YouTube'
      seen.add(videoId)
      tracks.push({
        sourceId: videoId,
        title: String(t),
        artist: String(artist),
        durationMs: parseLengthMs(obj.lengthText?.simpleText || obj.lengthText?.runs?.[0]?.text),
        sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      })
    })
  }

  if (!tracks.length) throw new Error('В плейлисте YouTube нет доступных видео (или он закрыт).')
  return { title, tracks }
}

function collectLockupTracks(
  node: unknown,
  tracks: Array<{ sourceId: string; title: string; artist: string; durationMs?: number; sourceUrl?: string }>,
  seen: Set<string>,
) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collectLockupTracks(item, tracks, seen)
    return
  }
  const obj = node as Record<string, any>
  if (obj.lockupViewModel) {
    const vm = obj.lockupViewModel
    const contentId = vm.contentId || vm.uniqueId
    const meta = vm.metadata?.lockupMetadataViewModel
    const title = meta?.title?.content
    let artist: string | undefined
    const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || []
    for (const row of rows) {
      for (const part of row.metadataParts || []) {
        const text = part?.text?.content
        if (text && !artist) artist = text
      }
    }
    if (typeof contentId === 'string' && contentId.length === 11 && title && !seen.has(contentId)) {
      seen.add(contentId)
      tracks.push({
        sourceId: contentId,
        title: String(title),
        artist: artist || 'YouTube',
        sourceUrl: `https://www.youtube.com/watch?v=${contentId}`,
      })
    }
  }
  for (const value of Object.values(obj)) collectLockupTracks(value, tracks, seen)
}

function parseLengthMs(text?: string): number | undefined {
  if (!text) return undefined
  const parts = text.split(':').map((p) => Number(p))
  if (parts.some((n) => Number.isNaN(n))) return undefined
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000
  return undefined
}
