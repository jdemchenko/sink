import type { SourceTrack } from './types.ts'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'

/**
 * Yandex Music public API is often geo-blocked (451) from datacenter IPs.
 * We try a few public endpoints and fail honestly if metadata is unavailable.
 */
export async function fetchYandexTrack(albumId: string, trackId: string): Promise<{
  title: string
  tracks: SourceTrack[]
}> {
  const sourceUrl = `https://music.yandex.ru/album/${albumId}/track/${trackId}`

  // Attempt 1: unofficial android client header
  const apiUrl = `https://api.music.yandex.net/tracks/${trackId}`
  try {
    const res = await fetch(apiUrl, {
      headers: {
        'user-agent': UA,
        accept: 'application/json',
        'x-yandex-music-client': 'YandexMusicAndroid/2402320',
      },
    })
    if (res.ok) {
      const data = (await res.json()) as any
      const track = data?.result?.[0] || data?.result
      if (track?.title) {
        const artists = (track.artists || []).map((a: any) => a.name).filter(Boolean).join(', ') || 'Неизвестный артист'
        return {
          title: track.title,
          tracks: [
            {
              sourceId: trackId,
              title: track.title,
              artist: artists,
              durationMs: track.durationMs,
              artworkUrl: track.coverUri
                ? `https://${String(track.coverUri).replace('%%', '400x400')}`
                : undefined,
              sourceUrl,
            },
          ],
        }
      }
    }
  } catch {
    // continue
  }

  // Attempt 2: HTML page / og-title (works in some regions)
  try {
    const res = await fetch(sourceUrl, {
      headers: {
        'user-agent': UA,
        'accept-language': 'ru-RU,ru;q=0.9',
        accept: 'text/html',
      },
    })
    if (res.ok) {
      const html = await res.text()
      const og = html.match(/property="og:title"\s+content="([^"]+)"/i)?.[1]
      const decoded = og ? decodeHtml(og) : ''
      // Typical: "Song — Artist" or "Artist — Song"
      if (decoded && !/яндекс музыка/i.test(decoded)) {
        const parts = decoded.split(/\s+[—–-]\s+/)
        let title = decoded
        let artist = 'Неизвестный артист'
        if (parts.length >= 2) {
          // Yandex og often "Title — Artist"
          title = parts[0].trim()
          artist = parts.slice(1).join(' — ').trim()
        }
        return {
          title,
          tracks: [{ sourceId: trackId, title, artist, sourceUrl }],
        }
      }
    }
  } catch {
    // continue
  }

  throw new Error(
    'Не удалось получить данные трека Яндекс Музыки с этого сервера (часто блокировка по региону). Попробуй Spotify или плейлист YouTube.',
  )
}

function decodeHtml(s: string) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}
