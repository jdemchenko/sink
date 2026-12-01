import type { LibraryState, PlayerState } from './types'

const LIBRARY_KEY = 'sink.library.v1'
const PLAYER_KEY = 'sink.player.v1'

export const emptyLibrary = (): LibraryState => ({
  playlists: [],
  tracks: {},
})

export const defaultPlayer = (): PlayerState => ({
  currentTrackId: null,
  queue: [],
  isPlaying: false,
  positionSec: 0,
  repeat: false,
  videoOpen: false,
})

export function loadLibrary(): LibraryState {
  try {
    const raw = localStorage.getItem(LIBRARY_KEY)
    if (!raw) return emptyLibrary()
    const parsed = JSON.parse(raw) as LibraryState
    if (!parsed || !Array.isArray(parsed.playlists) || typeof parsed.tracks !== 'object') {
      return emptyLibrary()
    }
    return parsed
  } catch {
    return emptyLibrary()
  }
}

export function saveLibrary(state: LibraryState): void {
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(state))
}

export function loadPlayer(): PlayerState {
  try {
    const raw = localStorage.getItem(PLAYER_KEY)
    if (!raw) return defaultPlayer()
    return { ...defaultPlayer(), ...(JSON.parse(raw) as PlayerState), isPlaying: false }
  } catch {
    return defaultPlayer()
  }
}

export function savePlayer(state: PlayerState): void {
  localStorage.setItem(PLAYER_KEY, JSON.stringify(state))
}

/** Demo guest data for chrome demos — optional seed. */
export function seedDemoLibrary(): LibraryState {
  const tracks = {
    t1: {
      id: 't1',
      title: 'Утренний свет',
      artist: 'Demo Artist',
      durationSec: 214,
      matchPercent: 88,
    },
    t2: {
      id: 't2',
      title: 'Тихая комната',
      artist: 'Demo Artist',
      durationSec: 186,
      matchPercent: 74,
    },
    t3: {
      id: 't3',
      title: 'Город ночью',
      artist: 'Другой артист',
      durationSec: 241,
      matchPercent: 91,
    },
  }
  return {
    playlists: [
      {
        id: 'pl-focus',
        name: 'Фокус',
        description: 'Демо-плейлист для проверки оболочки',
        trackIds: ['t1', 't2'],
        createdAt: new Date().toISOString(),
      },
      {
        id: 'pl-liked',
        name: 'Понравившиеся',
        trackIds: ['t3'],
        createdAt: new Date().toISOString(),
      },
    ],
    tracks,
  }
}
