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
  orderedQueue: [],
  isPlaying: false,
  positionSec: 0,
  shuffle: false,
  repeat: false,
  videoOpen: false,
  embedError: null,
  skipFailures: 0,
})

/** Refresh built-in demo rows so old livestream IDs / bot-wall marks don't stick. */
function repairDemoTracks(state: LibraryState): LibraryState {
  const demo = seedDemoLibrary()
  let changed = false
  const tracks = { ...state.tracks }
  for (const id of Object.keys(demo.tracks)) {
    const fresh = demo.tracks[id]
    const cur = tracks[id]
    if (!fresh || !cur || cur.platform !== 'demo') continue
    if (
      cur.youtubeId !== fresh.youtubeId ||
      cur.matchStatus !== fresh.matchStatus ||
      cur.matchNote !== fresh.matchNote
    ) {
      tracks[id] = { ...cur, ...fresh }
      changed = true
    }
  }
  return changed ? { ...state, tracks } : state
}

export function loadLibrary(): LibraryState {
  try {
    const raw = localStorage.getItem(LIBRARY_KEY)
    if (!raw) return emptyLibrary()
    const parsed = JSON.parse(raw) as LibraryState
    if (!parsed || !Array.isArray(parsed.playlists) || typeof parsed.tracks !== 'object') {
      return emptyLibrary()
    }
    return repairDemoTracks(parsed)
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
    const parsed = JSON.parse(raw) as Partial<PlayerState>
    return {
      ...defaultPlayer(),
      ...parsed,
      // A1b: shuffle never survives a new visit.
      shuffle: false,
      orderedQueue: Array.isArray(parsed.orderedQueue)
        ? parsed.orderedQueue
        : Array.isArray(parsed.queue)
          ? parsed.queue
          : [],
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
      orderedQueue: state.orderedQueue,
      positionSec: state.positionSec,
      // A1b: do not persist shuffle — cold start always linear until user toggles.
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
      // Stable short sample from YouTube IFrame API docs — livestreams often trip bot checks.
      youtubeId: 'M7lc1UVf-VE',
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
      youtubeId: 'aqz-KE-bpKQ',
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
