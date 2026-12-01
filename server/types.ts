export type SourcePlatform = 'spotify' | 'yandex' | 'youtube'

export type ParsedSource =
  | { platform: 'spotify'; kind: 'track' | 'playlist' | 'album'; id: string; url: string }
  | { platform: 'yandex'; kind: 'track'; albumId: string; trackId: string; url: string }
  | { platform: 'youtube'; kind: 'playlist' | 'video'; id: string; url: string }

export type SourceTrack = {
  sourceId: string
  title: string
  artist: string
  durationMs?: number
  artworkUrl?: string
  sourceUrl?: string
}

export type MatchStatus = 'matched' | 'unmatched' | 'embed_unavailable'

export type MatchedTrack = {
  id: string
  title: string
  artist: string
  durationSec: number
  artworkUrl?: string
  sourceUrl?: string
  platform: SourcePlatform
  externalId: string
  youtubeVideoId?: string
  youtubeTitle?: string
  matchPercent?: number
  matchStatus: MatchStatus
  matchNote: string
}

export type ImportJobStatus = 'queued' | 'running' | 'succeeded' | 'failed'

export type ImportJob = {
  id: string
  status: ImportJobStatus
  platform: SourcePlatform
  sourceUrl: string
  playlistName: string
  createdAt: string
  updatedAt: string
  finishedAt?: string
  message: string
  total: number
  processed: number
  matched: number
  unmatched: number
  playlistId?: string
  error?: string
  tracks: MatchedTrack[]
  /** Internal: remaining source rows for step-based matching (stripped from API). */
  pendingSourceTracks?: SourceTrack[]
  /** Internal: next index into pendingSourceTracks. */
  cursor?: number
}
