import { searchYoutube, type YoutubeSearchHit } from './youtube.ts'
import type { MatchedTrack, MatchStatus, SourcePlatform, SourceTrack } from './types.ts'

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\b(official|audio|video|lyrics|topic|hd|hq|mv|clip|remaster(?:ed)?|feat\.?|ft\.?)\b/g, ' ')
    .replace(/[^a-z0-9а-яёіїґ\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokens(s: string): Set<string> {
  return new Set(normalize(s).split(' ').filter((t) => t.length > 1))
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const t of a) if (b.has(t)) inter++
  const union = a.size + b.size - inter
  return union ? inter / union : 0
}

function scoreHit(track: SourceTrack, hit: YoutubeSearchHit): number {
  const titleN = normalize(track.title)
  const hitTitleN = normalize(hit.title)
  const artistN = normalize(track.artist)
  const channelN = normalize(hit.channel)

  const titleScore = jaccard(tokens(track.title), tokens(hit.title))
  const includesTitle = hitTitleN.includes(titleN) || titleN.includes(hitTitleN) ? 0.2 : 0

  let artistScore = 0
  const artistParts = artistN.split(/\s*(?:,|&|\/| x | и )\s*/).filter(Boolean)
  for (const part of artistParts) {
    if (part && (hitTitleN.includes(part) || channelN.includes(part))) {
      artistScore = Math.max(artistScore, 0.35)
    }
  }
  if (artistN && jaccard(tokens(track.artist), tokens(hit.channel)) > 0.4) {
    artistScore = Math.max(artistScore, 0.4)
  }

  let bonus = 0
  if (/\btopic\b/i.test(hit.channel)) bonus += 0.08
  if (/official/i.test(hit.title) || /official/i.test(hit.channel)) bonus += 0.05
  if (/karaoke|cover|nightcore|sped up|slowed|8d/i.test(hit.title) && !/karaoke|cover/i.test(track.title)) {
    bonus -= 0.25
  }

  const raw = titleScore * 0.55 + includesTitle + artistScore + bonus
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

  const query = `${track.artist} ${track.title}`.trim()
  let hits: YoutubeSearchHit[] = []
  try {
    hits = await searchYoutube(query, 8)
  } catch {
    return unmatched(track, platform, 'Поиск YouTube временно недоступен')
  }

  if (!hits.length) return unmatched(track, platform, 'На YouTube ничего не нашлось')

  const ranked = hits
    .map((hit) => ({ hit, score: scoreHit(track, hit) }))
    .sort((a, b) => b.score - a.score)

  const best = ranked[0]
  const percent = toPercent(best.score)

  // Threshold: require a reasonably close match
  if (best.score < 0.28 || percent < 35) {
    return unmatched(track, platform, 'Близкое видео на YouTube не найдено')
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
