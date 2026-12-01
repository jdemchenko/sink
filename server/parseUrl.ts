import type { ParsedSource } from './types.ts'

const SPOTIFY_HOSTS = new Set(['open.spotify.com', 'spotify.link', 'www.spotify.com', 'spotify.app.link'])
const YANDEX_HOSTS = new Set(['music.yandex.ru', 'music.yandex.com', 'music.yandex.by', 'music.yandex.kz'])
const YOUTUBE_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'])

function cleanUrl(raw: string): URL {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('Вставь ссылку.')
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(withProto)
  } catch {
    throw new Error('Это не похоже на ссылку. Нужен адрес Spotify, Яндекс Музыки или YouTube.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Поддерживаются только http/https ссылки.')
  }
  return url
}

function rejectRickroll(url: URL, videoId?: string) {
  const id = videoId || url.searchParams.get('v') || url.pathname.split('/').pop() || ''
  if (id === 'dQw4w9WgXcQ') {
    throw new Error('Это служебная ссылка-заглушка. Вставь настоящий трек или плейлист.')
  }
}

function youtubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] || ''
    return /^[\w-]{11}$/.test(id) ? id : null
  }
  const v = url.searchParams.get('v')
  if (v && /^[\w-]{11}$/.test(v)) return v
  const path = url.pathname.match(/\/(?:shorts|embed|live|v)\/([\w-]{11})/)
  return path?.[1] || null
}

function isYoutubePlaylistId(list: string): boolean {
  return /^[\w-]{10,}$/.test(list) && !list.startsWith('RD') && list !== 'WL' && list !== 'LL'
}

/** Follow Spotify share short-links (spotify.link / app.link) to open.spotify.com. */
export async function resolveSourceUrl(raw: string): Promise<string> {
  const url = cleanUrl(raw)
  const host = url.hostname.toLowerCase()
  if (!host.includes('spotify.link') && host !== 'spotify.app.link') {
    return url.toString()
  }
  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        accept: 'text/html',
      },
    })
    if (res.url && /spotify\.com/i.test(res.url)) return res.url
  } catch {
    /* fall through */
  }
  throw new Error('Не удалось раскрыть короткую ссылку Spotify. Открой её в браузере и скопируй полный адрес.')
}

export function parseSourceUrl(raw: string): ParsedSource {
  const url = cleanUrl(raw)
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const hostFull = url.hostname.toLowerCase()

  if (
    SPOTIFY_HOSTS.has(hostFull) ||
    host === 'open.spotify.com' ||
    host.endsWith('spotify.com') ||
    host.includes('spotify.link')
  ) {
    if (host.includes('spotify.link') || hostFull === 'spotify.app.link') {
      throw new Error('Короткую ссылку Spotify нужно раскрыть на сервере — попробуй ещё раз.')
    }
    // /track/{id} /playlist/{id} /album/{id} (ignore international prefix /intl-xx/)
    const path = url.pathname.replace(/\/intl-[a-z]{2}\//i, '/')
    const m = path.match(/\/(track|playlist|album)\/([a-zA-Z0-9]{10,32})/)
    if (!m) throw new Error('Нужна ссылка на трек, альбом или плейлист Spotify.')
    return {
      platform: 'spotify',
      kind: m[1] as 'track' | 'playlist' | 'album',
      id: m[2],
      url: `https://open.spotify.com/${m[1]}/${m[2]}`,
    }
  }

  if (YANDEX_HOSTS.has(hostFull) || host.startsWith('music.yandex.')) {
    // Strict: /album/{digits}/track/{digits} — reject nonsense short IDs like 1/2
    const m = url.pathname.match(/\/album\/(\d+)\/track\/(\d+)/)
    if (!m) {
      throw new Error('Для Яндекс Музыки нужна ссылка на трек вида music.yandex.ru/album/…/track/…')
    }
    const albumId = m[1]
    const trackId = m[2]
    // Strong validation: real Yandex IDs are reasonably long; reject toy paths like /album/1/track/2
    if (albumId.length < 4 || trackId.length < 4 || Number(albumId) < 1000 || Number(trackId) < 1000) {
      throw new Error('Ссылка Яндекс Музыки выглядит некорректной. Проверь, что скопировал публичный трек.')
    }
    return {
      platform: 'yandex',
      kind: 'track',
      albumId,
      trackId,
      url: `https://music.yandex.ru/album/${albumId}/track/${trackId}`,
    }
  }

  if (YOUTUBE_HOSTS.has(hostFull) || host.endsWith('youtube.com') || host === 'youtu.be') {
    const list = url.searchParams.get('list')
    // Prefer explicit playlist URLs; watch?v=…&list=… still imports the playlist when list= is a real one.
    if (list && isYoutubePlaylistId(list)) {
      return {
        platform: 'youtube',
        kind: 'playlist',
        id: list,
        url: `https://www.youtube.com/playlist?list=${list}`,
      }
    }

    const videoId = youtubeVideoId(url)
    if (videoId) {
      rejectRickroll(url, videoId)
      return {
        platform: 'youtube',
        kind: 'video',
        id: videoId,
        url: `https://www.youtube.com/watch?v=${videoId}`,
      }
    }

    throw new Error('Для YouTube нужна ссылка на видео (watch/youtu.be) или плейлист (list=…).')
  }

  throw new Error('Поддерживаются ссылки Spotify, Яндекс Музыки и YouTube (трек или плейлист).')
}
