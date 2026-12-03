import { searchYoutube, type YoutubeSearchHit } from './youtube.ts'
import type { MatchedTrack, MatchStatus, SourcePlatform, SourceTrack } from './types.ts'

function isPlaceholderArtist(artist: string): boolean {
  const lower = artist.trim().toLowerCase()
  return (
    !lower ||
    lower === 'youtube' ||
    lower === 'неизвестный артист' ||
    lower === 'unknown artist' ||
    lower === 'various artists'
  )
}

function normalize(s: string): string {
  let out = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ё/g, 'е')
  const withoutBrackets = out.replace(/\(.*?\)|\[.*?\]/g, ' ')
  if (withoutBrackets.trim()) out = withoutBrackets
  return out
    .replace(
      /\b(official|audio|video|lyrics?|topic|hd|hq|4k|mv|clip|remaster(?:ed)?|feat\.?|ft\.?|prod\.?|клип|премьера|аудио|текст|слова)\b/gi,
      ' ',
    )
    .replace(/[^a-z0-9а-яіїґ\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokens(s: string): Set<string> {
  const words = normalize(s).split(' ').filter(Boolean)
  const filtered = words.filter((t) => t.length > 1)
  return new Set(filtered.length ? filtered : words)
}

const CYR_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'i', ґ: 'g',
}

function transliterateCyrillic(s: string): string {
  let out = ''
  for (const ch of s) out += CYR_MAP[ch] ?? ch
  return out
}

function containsWholePhrase(haystack: string, phrase: string): boolean {
  if (!haystack || !phrase) return false
  return ` ${haystack} `.includes(` ${phrase} `)
}

function parseLengthMs(text?: string): number | undefined {
  if (!text) return undefined
  const parts = text.split(':').map((p) => Number(p))
  if (parts.some((n) => !Number.isFinite(n))) return undefined
  if (parts.length === 3) return (parts[0]! * 3600 + parts[1]! * 60 + parts[2]!) * 1000
  if (parts.length === 2) return (parts[0]! * 60 + parts[1]!) * 1000
  return undefined
}

export function scoreHit(track: SourceTrack, hit: YoutubeSearchHit): number {
  const titleN = normalize(track.title)
  const hitTitleN = normalize(hit.title)
  const artistKnown = !isPlaceholderArtist(track.artist)
  const artistN = artistKnown ? normalize(track.artist) : ''
  const channelN = normalize(hit.channel)

  const trackTitleTokens = tokens(track.title)
  const hitTitleTokens = tokens(hit.title)
  const artistTokens = artistKnown ? tokens(track.artist) : new Set<string>()
  const hitCorpusTokens = tokens(`${hit.title} ${hit.channel}`)

  let titleOverlap = 0
  for (const t of trackTitleTokens) if (hitTitleTokens.has(t)) titleOverlap++
  const translitTrackTitleTokens = new Set([...trackTitleTokens].map(transliterateCyrillic))
  const translitHitTitleTokens = new Set([...hitTitleTokens].map(transliterateCyrillic))
  let translitTitleOverlap = 0
  for (const t of translitTrackTitleTokens) if (translitHitTitleTokens.has(t)) translitTitleOverlap++
  const effectiveTitleOverlap = Math.max(titleOverlap, translitTitleOverlap)
  const titleRecall = trackTitleTokens.size ? effectiveTitleOverlap / trackTitleTokens.size : 0

  const titleTranslit = transliterateCyrillic(titleN)
  const hitTitleTranslit = transliterateCyrillic(hitTitleN)
  const exactTitlePhrase =
    containsWholePhrase(hitTitleN, titleN) ||
    (Boolean(titleTranslit) && containsWholePhrase(hitTitleTranslit, titleTranslit))

  const translitArtistTokens = new Set([...artistTokens].map(transliterateCyrillic))
  const hitTitleNonArtist = new Set([...hitTitleTokens].filter((t) => !artistTokens.has(t)))
  const denomTokens = hitTitleNonArtist.size ? hitTitleNonArtist : hitTitleTokens
  const translitDenomTokens = new Set(
    [...denomTokens].map(transliterateCyrillic).filter((t) => !translitArtistTokens.has(t)),
  )
  let directDenomOverlap = 0
  for (const t of trackTitleTokens) if (denomTokens.has(t)) directDenomOverlap++
  const translitDenomBase = translitDenomTokens.size ? translitDenomTokens : translitHitTitleTokens
  let translitDenomOverlap = 0
  for (const t of translitTrackTitleTokens) if (translitDenomBase.has(t)) translitDenomOverlap++
  const effectiveDenomCount = Math.max(
    1,
    Math.min(denomTokens.size, translitDenomTokens.size || denomTokens.size),
  )
  const titlePrecision = denomTokens.size
    ? Math.min(1, Math.max(directDenomOverlap, translitDenomOverlap) / effectiveDenomCount)
    : 0
  const titleF1 =
    titleRecall + titlePrecision > 0
      ? (2 * titleRecall * titlePrecision) / (titleRecall + titlePrecision)
      : 0

  // HARD GATE 1: Never match a different song by the same artist (zero title overlap).
  if (trackTitleTokens.size > 0 && !exactTitlePhrase) {
    const minRecall = trackTitleTokens.size <= 2 ? 0.99 : 0.6
    if (titleRecall < minRecall) return 0
  }

  // HARD GATE 2: Never match a same-named song by a completely different artist.
  let artistScore = 0
  if (artistKnown && artistN) {
    const artistParts = artistN.split(/\s*(?:,|&|\/| x | и )\s*/).filter(Boolean)
    for (const part of artistParts) {
      const partTranslit = transliterateCyrillic(part)
      if (
        containsWholePhrase(hitTitleN, part) ||
        containsWholePhrase(channelN, part) ||
        (partTranslit &&
          (containsWholePhrase(hitTitleTranslit, partTranslit) ||
            containsWholePhrase(transliterateCyrillic(channelN), partTranslit)))
      ) {
        artistScore = Math.max(artistScore, 1.0)
      }
    }
    if (artistScore < 1.0 && artistTokens.size > 0) {
      let directOverlap = 0
      for (const t of artistTokens) if (hitCorpusTokens.has(t)) directOverlap++
      const directRecall = directOverlap / artistTokens.size
      const translitArtistTokens = new Set([...artistTokens].map(transliterateCyrillic))
      const translitCorpusTokens = new Set([...hitCorpusTokens].map(transliterateCyrillic))
      let translitOverlap = 0
      for (const t of translitArtistTokens) if (translitCorpusTokens.has(t)) translitOverlap++
      const translitRecall = translitOverlap / translitArtistTokens.size
      artistScore = Math.max(artistScore, directRecall, translitRecall)
    }

    const minArtistRecall = artistTokens.size <= 2 ? 0.5 : 0.45
    if (artistScore < minArtistRecall) return 0
  }

  let durationBonus = 0
  const hitMs = parseLengthMs(hit.lengthText)
  if (track.durationMs && track.durationMs > 0 && hitMs && hitMs > 0) {
    const trackSec = track.durationMs / 1000
    const hitSec = hitMs / 1000
    const diff = Math.abs(trackSec - hitSec)
    if (diff <= 10) durationBonus += 0.12
    else if (diff <= 25) durationBonus += 0.06
    else if (hitSec < 45 && trackSec >= 90) durationBonus -= 0.35
    else if (diff > 180) durationBonus -= 0.4
    else if (diff > 90) durationBonus -= 0.2
  }

  let bonus = 0
  if (/\btopic\b/i.test(hit.channel)) bonus += 0.1
  if (/official\s+audio/i.test(hit.title)) bonus += 0.07
  else if (/official/i.test(hit.title) || /official/i.test(hit.channel)) bonus += 0.04

  const junkRe =
    /karaoke|караоке|cover|кавер|минус(?:овка)?|nightcore|sped\s*up|slowed|8d|reverb|mashup|мешап|реакция|reaction|разбор|tutorial|lesson|full\s*album|весь\s*альбом|1\s*hour|10\s*hours|snippet|сниппет|тизер|teaser/i
  if (junkRe.test(hit.title) && !junkRe.test(track.title)) {
    bonus -= 0.45
  }
  const altRe = /\b(remix|ремикс|live|лайв|концерт|concert|acoustic|акустика|instrumental|инструментал)\b/i
  if (altRe.test(hit.title) && !altRe.test(track.title)) {
    bonus -= 0.25
  }

  const titleComponent = titleF1 * 0.42 + (exactTitlePhrase ? 0.14 : 0)
  const artistComponent = artistKnown ? artistScore * 0.34 : 0.22
  const raw = titleComponent + artistComponent + durationBonus + bonus
  return Math.max(0, Math.min(0.99, raw))
}

function toPercent(score: number): number {
  return Math.round(score * 100)
}

export async function matchTrackToYoutube(
  track: SourceTrack,
  platform: SourcePlatform,
): Promise<MatchedTrack> {
  // YouTube playlist / single-video items are already YouTube videos
  if (platform === 'youtube') {
    return {
      id: `yt-${track.sourceId}`,
      title: track.title,
      artist: track.artist,
      durationSec: track.durationMs ? Math.round(track.durationMs / 1000) : 0,
      artworkUrl: track.artworkUrl || youtubeThumb(track.sourceId),
      sourceUrl: track.sourceUrl,
      platform,
      externalId: track.sourceId,
      youtubeVideoId: track.sourceId,
      youtubeTitle: track.title,
      matchPercent: 100,
      matchStatus: 'matched',
      matchNote: 'Видео YouTube',
    }
  }

  const cleanArtist = isPlaceholderArtist(track.artist) ? '' : track.artist.trim()
  const cleanTitle = track.title.trim()
  const primaryQuery = cleanArtist ? `${cleanArtist} - ${cleanTitle}` : cleanTitle
  let hits: YoutubeSearchHit[] = []
  try {
    hits = await searchYoutube(primaryQuery, 10)
  } catch {
    return unmatched(track, platform, 'Поиск YouTube временно недоступен')
  }

  let ranked = hits
    .map((hit) => ({ hit, score: scoreHit(track, hit) }))
    .sort((a, b) => b.score - a.score)

  if (!ranked.length || ranked[0]!.score < 0.5) {
    const secondaryQuery = cleanArtist ? `${cleanArtist} ${cleanTitle} audio` : `${cleanTitle} audio`
    try {
      const extraHits = await searchYoutube(secondaryQuery, 8)
      if (extraHits.length) {
        const seen = new Set(hits.map((h) => h.videoId))
        for (const h of extraHits) {
          if (!seen.has(h.videoId)) {
            seen.add(h.videoId)
            hits.push(h)
          }
        }
        ranked = hits
          .map((hit) => ({ hit, score: scoreHit(track, hit) }))
          .sort((a, b) => b.score - a.score)
      }
    } catch {
      /* keep primary hits */
    }
  }

  if (!hits.length) return unmatched(track, platform, 'На YouTube ничего не нашлось')

  const best = ranked[0]!
  const percent = toPercent(best.score)

  // Threshold: require a confident match on both title and artist
  if (best.score < 0.48 || percent < 48) {
    return unmatched(track, platform, 'Точное совпадение на YouTube не найдено')
  }

  const status: MatchStatus = 'matched'
  return {
    id: `${platform}-${track.sourceId}-${best.hit.videoId}`,
    title: track.title,
    artist: track.artist,
    durationSec: track.durationMs ? Math.round(track.durationMs / 1000) : 0,
    artworkUrl: track.artworkUrl || youtubeThumb(best.hit.videoId),
    sourceUrl: track.sourceUrl,
    platform,
    externalId: track.sourceId,
    youtubeVideoId: best.hit.videoId,
    youtubeTitle: best.hit.title,
    matchPercent: percent,
    matchStatus: status,
      matchNote: best.hit.title ? `«${best.hit.title}»` : 'Найден на YouTube',
    }
  }

function youtubeThumb(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
}

function unmatched(track: SourceTrack, platform: SourcePlatform, note: string): MatchedTrack {
  return {
    id: `${platform}-${track.sourceId}-unmatched`,
    title: track.title,
    artist: track.artist,
    durationSec: track.durationMs ? Math.round(track.durationMs / 1000) : 0,
    artworkUrl: track.artworkUrl,
    sourceUrl: track.sourceUrl,
    platform,
    externalId: track.sourceId,
    matchStatus: 'unmatched',
    matchNote: note,
  }
}
