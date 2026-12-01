import type { SourceTrack } from './types.ts'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'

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

function extractNextData(html: string): unknown {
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

export async function fetchSpotifyCollection(
  kind: 'track' | 'playlist' | 'album',
  id: string,
): Promise<{ title: string; tracks: SourceTrack[] }> {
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
  const entity = entityFromNext(extractNextData(html))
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

  const list = entity.trackList || []
  if (!list.length) throw new Error('В этом плейлисте/альбоме Spotify нет доступных треков.')

  const tracks: SourceTrack[] = list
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

  return { title: collectionTitle, tracks }
}
