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
  embedError: null,
  skipFailures: 0,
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
    return {
      ...defaultPlayer(),
      ...(JSON.parse(raw) as PlayerState),
      isPlaying: false,
      embedError: null,
      skipFailures: 0,
    }
  } catch {
    return defaultPlayer()
  }
}

export function savePlayer(state: PlayerState): void {
  localStorage.setItem(
    PLAYER_KEY,
    JSON.stringify({
      currentTrackId: state.currentTrackId,
      queue: state.queue,
      positionSec: state.positionSec,
      repeat: state.repeat,
      videoOpen: false,
      isPlaying: false,
      embedError: null,
      skipFailures: 0,
    }),
  )
}

/** Secondary demo catalog for chrome — not equal weight to URL import. */
export function seedDemoLibrary(): LibraryState {
  const tracks = {
    'demo-t1': {
      id: 'demo-t1',
      title: 'Утренний свет',
      artist: 'Демо-артист',
      durationSec: 214,
      youtubeId: '5qap5aO4i9A',
      matchPercent: 100,
      matchStatus: 'matched' as const,
      matchNote: 'Пример',
      platform: 'demo' as const,
    },
    'demo-t2': {
      id: 'demo-t2',
      title: 'Тихая комната',
      artist: 'Демо-артист',
      durationSec: 186,
      youtubeId: 'DWcJFNfaw9c',
      matchPercent: 100,
      matchStatus: 'matched' as const,
      matchNote: 'Пример',
      platform: 'demo' as const,
    },
    'demo-t3': {
      id: 'demo-t3',
      title: 'Город ночью',
      artist: 'Другой артист',
      durationSec: 241,
      matchStatus: 'unmatched' as const,
      matchNote: 'В примере нет видео',
      platform: 'demo' as const,
    },
  }
  return {
    playlists: [
      {
        id: 'pl-demo-focus',
        name: 'Фокус (пример)',
        description: 'Небольшой набор, чтобы посмотреть, как выглядит библиотека',
        trackIds: ['demo-t1', 'demo-t2'],
        createdAt: new Date().toISOString(),
        platform: 'demo',
      },
      {
        id: 'pl-demo-liked',
        name: 'Понравившиеся (пример)',
        trackIds: ['demo-t3'],
        createdAt: new Date().toISOString(),
        platform: 'demo',
      },
    ],
    tracks,
  }
}
