import dns from 'node:dns/promises'
import net from 'node:net'
import type { ParsedSource } from './types.ts'

/** Exact hosts, or registrable suffixes matched only as `host === s` or `host.endsWith('.' + s)`. */
const SPOTIFY_HOST_SUFFIXES = ['spotify.com', 'spotify.link', 'spotify.app.link'] as const
const YANDEX_HOSTS = [
  'music.yandex.ru',
  'music.yandex.com',
  'music.yandex.by',
  'music.yandex.kz',
] as const
const YOUTUBE_HOST_SUFFIXES = ['youtube.com', 'youtu.be'] as const

const SHORT_SPOTIFY_HOSTS = new Set(['spotify.link', 'spotify.app.link'])

function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, '')
}

/** Exact match or label-boundary suffix (never `evilspotify.com` / `spotify.com.evil.com`). */
export function hostMatchesAllowlist(hostname: string, allow: readonly string[]): boolean {
  const host = normalizeHostname(hostname)
  if (!host || net.isIP(host)) return false
  for (const entry of allow) {
    const e = normalizeHostname(entry)
    if (host === e || host.endsWith(`.${e}`)) return true
  }
  return false
}

function isPrivateOrLocalIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map((x) => Number(x))
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
    if (a >= 224) return true
    return false
  }
  if (net.isIPv6(ip)) {
    const n = ip.toLowerCase()
    if (n === '::' || n === '::1') return true
    if (n.startsWith('fc') || n.startsWith('fd')) return true // ULA
    if (n.startsWith('fe80:')) return true // link-local
    if (n.startsWith('ff')) return true // multicast
    if (n.startsWith('::ffff:')) return isPrivateOrLocalIp(n.slice('::ffff:'.length))
    return false
  }
  return true
}

/** Reject hostnames that resolve only/also to private, loopback, or link-local addresses. */
export async function assertHostnameResolvesPublic(hostname: string): Promise<void> {
  const host = normalizeHostname(hostname)
  if (!host || net.isIP(host)) {
    throw new Error('Ссылки с IP-адресом не поддерживаются.')
  }
  let records: dns.LookupAddress[]
  try {
    records = await dns.lookup(host, { all: true, verbatim: true })
  } catch {
    throw new Error('Не удалось проверить адрес ссылки.')
  }
  if (!records.length) throw new Error('Не удалось проверить адрес ссылки.')
  for (const rec of records) {
    if (isPrivateOrLocalIp(rec.address)) {
      throw new Error('Ссылка указывает на недопустимый адрес.')
    }
  }
}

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
  if (url.protocol !== 'https:') {
    throw new Error('Поддерживаются только https-ссылки.')
  }
  if (url.username || url.password) {
    throw new Error('Ссылка с логином/паролем не поддерживается.')
  }
  if (net.isIP(normalizeHostname(url.hostname))) {
    throw new Error('Ссылки с IP-адресом не поддерживаются.')
  }
  return url
}

function assertImportHostAllowed(url: URL): void {
  const host = normalizeHostname(url.hostname)
  const ok =
    hostMatchesAllowlist(host, SPOTIFY_HOST_SUFFIXES) ||
    hostMatchesAllowlist(host, YANDEX_HOSTS) ||
    hostMatchesAllowlist(host, YOUTUBE_HOST_SUFFIXES)
  if (!ok) {
    throw new Error('Поддерживаются ссылки Spotify, Яндекс Музыки и YouTube (трек или плейлист).')
  }
}

function rejectRickroll(url: URL, videoId?: string) {
  const id = videoId || url.searchParams.get('v') || url.pathname.split('/').pop() || ''
  if (id === 'dQw4w9WgXcQ') {
    throw new Error('Это служебная ссылка-заглушка. Вставь настоящий трек или плейлист.')
  }
}

function youtubeVideoId(url: URL): string | null {
  const host = normalizeHostname(url.hostname)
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

/**
 * Safe GET with manual redirects: each hop must stay on the allowlist,
 * use https, and resolve to a public IP. Never follows off-allowlist Location.
 */
export async function safeAllowlistedGet(
  startUrl: string,
  allow: readonly string[],
  opts?: { maxRedirects?: number },
): Promise<{ finalUrl: string; status: number }> {
  const maxRedirects = opts?.maxRedirects ?? 5
  let current = cleanUrl(startUrl)
  assertImportHostOrAllow(current, allow)
  await assertHostnameResolvesPublic(current.hostname)

  for (let i = 0; i <= maxRedirects; i++) {
    const res = await fetch(current.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        accept: 'text/html',
      },
    })

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) throw new Error('Некорректный редирект.')
      const next = new URL(loc, current)
      if (next.protocol !== 'https:') {
        throw new Error('Редирект на не-https запрещён.')
      }
      assertImportHostOrAllow(next, allow)
      await assertHostnameResolvesPublic(next.hostname)
      current = next
      continue
    }

    return { finalUrl: current.toString(), status: res.status }
  }

  throw new Error('Слишком много редиректов.')
}

function assertImportHostOrAllow(url: URL, allow: readonly string[]): void {
  if (url.protocol !== 'https:') throw new Error('Поддерживаются только https-ссылки.')
  if (!hostMatchesAllowlist(url.hostname, allow)) {
    throw new Error('Редирект на недопустимый хост запрещён.')
  }
}

/** Follow Spotify share short-links to open.spotify.com without open redirects. */
export async function resolveSourceUrl(raw: string): Promise<string> {
  const url = cleanUrl(raw)
  assertImportHostAllowed(url)
  const host = normalizeHostname(url.hostname)

  const isShort =
    hostMatchesAllowlist(host, ['spotify.link', 'spotify.app.link']) &&
    !hostMatchesAllowlist(host, ['spotify.com'])
  if (!isShort) {
    // Non-short links: no outbound fetch; just return normalized https URL.
    return url.toString()
  }

  // Short links may redirect only within Spotify allowlist.
  const { finalUrl } = await safeAllowlistedGet(url.toString(), SPOTIFY_HOST_SUFFIXES)
  const final = new URL(finalUrl)
  if (!hostMatchesAllowlist(final.hostname, ['spotify.com'])) {
    throw new Error(
      'Не удалось раскрыть короткую ссылку Spotify. Открой её в браузере и скопируй полный адрес.',
    )
  }
  return final.toString()
}

export function parseSourceUrl(raw: string): ParsedSource {
  const url = cleanUrl(raw)
  assertImportHostAllowed(url)
  const host = normalizeHostname(url.hostname)

  if (hostMatchesAllowlist(host, SPOTIFY_HOST_SUFFIXES)) {
    const isShort =
      hostMatchesAllowlist(host, ['spotify.link', 'spotify.app.link']) &&
      !hostMatchesAllowlist(host, ['spotify.com'])
    if (isShort || SHORT_SPOTIFY_HOSTS.has(host)) {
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

  if (hostMatchesAllowlist(host, YANDEX_HOSTS)) {
    const m = url.pathname.match(/\/album\/(\d+)\/track\/(\d+)/)
    if (!m) {
      throw new Error('Для Яндекс Музыки нужна ссылка на трек вида music.yandex.ru/album/…/track/…')
    }
    const albumId = m[1]
    const trackId = m[2]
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

  if (hostMatchesAllowlist(host, YOUTUBE_HOST_SUFFIXES)) {
    const list = url.searchParams.get('list')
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
