export type Track = {
  id: string
  title: string
  artist: string
  durationSec: number
  youtubeId?: string
  matchPercent?: number
}

export type Playlist = {
  id: string
  name: string
  description?: string
  trackIds: string[]
  createdAt: string
}

export type LibraryState = {
  playlists: Playlist[]
  tracks: Record<string, Track>
}

export type PlayerState = {
  currentTrackId: string | null
  queue: string[]
  isPlaying: boolean
  positionSec: number
  repeat: boolean
  videoOpen: boolean
}
