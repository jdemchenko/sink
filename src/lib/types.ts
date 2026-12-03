export type MatchStatus = 'matched' | 'unmatched' | 'embed_unavailable'

export type Track = {
  id: string
  title: string
  artist: string
  durationSec: number
  youtubeId?: string
  youtubeTitle?: string
  matchPercent?: number
  matchStatus?: MatchStatus
  matchNote?: string
  artworkUrl?: string
  sourceUrl?: string
  platform?: 'spotify' | 'yandex' | 'youtube' | 'demo'
  lyrics?: string
}

export type Playlist = {
  id: string
  name: string
  description?: string
  trackIds: string[]
  createdAt: string
  sourceUrl?: string
  platform?: string
}

export type LibraryState = {
  playlists: Playlist[]
  tracks: Record<string, Track>
}

export type PlayerState = {
  currentTrackId: string | null
  queue: string[]
  /** Natural play order — used to restore when sticky shuffle turns off. */
  orderedQueue: string[]
  isPlaying: boolean
  positionSec: number
  /** Sticky shuffle mode for the current session only (not persisted). */
  shuffle: boolean
  repeat: boolean
  videoOpen: boolean
  embedError: string | null
  skipFailures: number
}

export type ImportJobClient = {
  id: string
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  platform: string
  sourceUrl: string
  playlistName: string
  message: string
  total: number
  processed: number
  matched: number
  unmatched: number
  playlistId?: string
  error?: string
  tracks: Array<{
    id: string
    title: string
    artist: string
    durationSec: number
    artworkUrl?: string
    sourceUrl?: string
    platform: 'spotify' | 'yandex' | 'youtube'
    externalId: string
    youtubeVideoId?: string
    youtubeTitle?: string
    matchPercent?: number
    matchStatus: MatchStatus
    matchNote: string
  }>
}
