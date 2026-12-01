import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { startImport, stepImport } from './api'
import {
  defaultPlayer,
  loadLibrary,
  loadPlayer,
  saveLibrary,
  savePlayer,
  seedDemoLibrary,
} from './storage'
import type { ImportJobClient, LibraryState, PlayerState, Playlist, Track } from './types'

/** Max consecutive embed failures before stopping auto-advance. */
export const EMBED_SKIP_CAP = 2

type AppContextValue = {
  library: LibraryState
  player: PlayerState
  activeImport: ImportJobClient | null
  importBusy: boolean
  beginProgressiveImport: (url: string, playlistName: string) => Promise<ImportJobClient>
  clearActiveImport: () => void
  loadDemo: () => void
  clearLibrary: () => void
  replaceLibrary: (next: LibraryState) => void
  getPlaylist: (id: string) => Playlist | undefined
  upsertFromImportJob: (job: ImportJobClient) => string
  renamePlaylist: (id: string, name: string) => void
  deletePlaylist: (id: string) => void
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void
  shufflePlaylist: (playlistId: string, opts?: { play?: boolean }) => void
  shuffleQueue: () => void
  playTrack: (track: Track, queue?: string[]) => void
  togglePlay: () => void
  setPlaying: (playing: boolean) => void
  toggleRepeat: () => void
  toggleVideo: () => void
  closeVideo: () => void
  skipNext: () => void
  skipPrev: () => void
  setPosition: (sec: number) => void
  reportEmbedError: (message: string) => void
  clearEmbedError: () => void
}

function shuffleIds(ids: string[]): string[] {
  const next = [...ids]
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = next[i]!
    next[i] = next[j]!
    next[j] = tmp
  }
  return next
}

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: ReactNode }) {
  const [library, setLibrary] = useState<LibraryState>(() => loadLibrary())
  const [player, setPlayer] = useState<PlayerState>(() => loadPlayer())
  const [activeImport, setActiveImport] = useState<ImportJobClient | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const importRunRef = useRef(0)

  useEffect(() => {
    saveLibrary(library)
  }, [library])

  useEffect(() => {
    savePlayer(player)
  }, [player])

  const loadDemo = useCallback(() => {
    setLibrary((prev) => {
      const demo = seedDemoLibrary()
      // Merge demo without wiping real imports
      return {
        playlists: [
          ...demo.playlists.filter((p) => !prev.playlists.some((x) => x.id === p.id)),
          ...prev.playlists,
        ],
        tracks: { ...demo.tracks, ...prev.tracks },
      }
    })
  }, [])

  const clearLibrary = useCallback(() => {
    setLibrary({ playlists: [], tracks: {} })
    setPlayer(defaultPlayer())
  }, [])

  const replaceLibrary = useCallback((next: LibraryState) => {
    setLibrary({
      playlists: next.playlists || [],
      tracks: next.tracks || {},
    })
  }, [])

  const getPlaylist = useCallback(
    (id: string) => library.playlists.find((p) => p.id === id),
    [library.playlists],
  )

  const upsertFromImportJob = useCallback((job: ImportJobClient) => {
    const plId = job.playlistId || `pl-${job.id}`
    const playableIds: string[] = []
    setLibrary((prev) => {
      const tracks = { ...prev.tracks }
      const trackIds: string[] = []
      for (const t of job.tracks) {
        const track: Track = {
          id: t.id,
          title: t.title,
          artist: t.artist,
          durationSec: t.durationSec,
          youtubeId: t.youtubeVideoId,
          youtubeTitle: t.youtubeTitle,
          matchPercent: t.matchPercent,
          matchStatus: t.matchStatus,
          matchNote: t.matchNote,
          artworkUrl: t.artworkUrl,
          sourceUrl: t.sourceUrl,
          platform: t.platform,
        }
        tracks[track.id] = track
        trackIds.push(track.id)
        if (track.matchStatus === 'matched' && track.youtubeId) playableIds.push(track.id)
      }

      const existingIdx = prev.playlists.findIndex((p) => p.id === plId)
      const playlist: Playlist = {
        id: plId,
        name: job.playlistName || 'Импорт',
        description: job.message,
        trackIds,
        createdAt: existingIdx >= 0 ? prev.playlists[existingIdx].createdAt : new Date().toISOString(),
        sourceUrl: job.sourceUrl,
        platform: job.platform,
      }

      const playlists = [...prev.playlists]
      if (existingIdx >= 0) playlists[existingIdx] = playlist
      else playlists.unshift(playlist)

      return { playlists, tracks }
    })

    // Grow the active queue when listening to this playlist mid-import.
    if (playableIds.length) {
      setPlayer((prev) => {
        if (!prev.currentTrackId) return prev
        const listeningHere =
          playableIds.includes(prev.currentTrackId) ||
          prev.queue.some((id) => playableIds.includes(id))
        if (!listeningHere) return prev
        const merged = [...prev.queue]
        for (const id of playableIds) {
          if (!merged.includes(id)) merged.push(id)
        }
        return merged.length === prev.queue.length ? prev : { ...prev, queue: merged }
      })
    }
    return plId
  }, [])

  const clearActiveImport = useCallback(() => {
    importRunRef.current += 1
    setImportBusy(false)
  }, [])

  const beginProgressiveImport = useCallback(
    async (url: string, playlistName: string) => {
      const runId = ++importRunRef.current
      setImportBusy(true)
      setActiveImport(null)
      try {
        let job = await startImport(url, playlistName)
        if (runId !== importRunRef.current) return job
        setActiveImport(job)
        upsertFromImportJob(job)

        while (job.status === 'queued' || job.status === 'running') {
          if (runId !== importRunRef.current) return job
          job = await stepImport(job.id)
          if (runId !== importRunRef.current) return job
          setActiveImport(job)
          upsertFromImportJob(job)
          // Yield so UI can paint / user can tap play between batches.
          await new Promise((r) => window.setTimeout(r, 30))
        }
        return job
      } finally {
        if (runId === importRunRef.current) setImportBusy(false)
      }
    },
    [upsertFromImportJob],
  )

  const renamePlaylist = useCallback((id: string, name: string) => {
    setLibrary((prev) => ({
      ...prev,
      playlists: prev.playlists.map((p) => (p.id === id ? { ...p, name } : p)),
    }))
  }, [])

  const deletePlaylist = useCallback((id: string) => {
    setLibrary((prev) => {
      const target = prev.playlists.find((p) => p.id === id)
      const playlists = prev.playlists.filter((p) => p.id !== id)
      const used = new Set(playlists.flatMap((p) => p.trackIds))
      const tracks = { ...prev.tracks }
      if (target) {
        for (const tid of target.trackIds) {
          if (!used.has(tid)) delete tracks[tid]
        }
      }
      return { playlists, tracks }
    })
    setPlayer((prev) => {
      if (!prev.currentTrackId) return prev
      // If current track removed, stop
      return prev
    })
  }, [])

  const removeTrackFromPlaylist = useCallback((playlistId: string, trackId: string) => {
    setLibrary((prev) => {
      const playlists = prev.playlists.map((p) =>
        p.id === playlistId ? { ...p, trackIds: p.trackIds.filter((id) => id !== trackId) } : p,
      )
      const used = new Set(playlists.flatMap((p) => p.trackIds))
      const tracks = { ...prev.tracks }
      if (!used.has(trackId)) delete tracks[trackId]
      return { playlists, tracks }
    })
  }, [])

  const shufflePlaylist = useCallback((playlistId: string, opts?: { play?: boolean }) => {
    const shouldPlay = Boolean(opts?.play)
    setLibrary((prev) => {
      const target = prev.playlists.find((p) => p.id === playlistId)
      if (!target || target.trackIds.length < 2) return prev
      const shuffled = shuffleIds(target.trackIds)
      const playlists = prev.playlists.map((p) =>
        p.id === playlistId ? { ...p, trackIds: shuffled } : p,
      )

      const playable = shuffled.filter((id) => {
        const t = prev.tracks[id]
        return Boolean(t?.youtubeId && t.matchStatus === 'matched')
      })

      queueMicrotask(() => {
        setPlayer((p) => {
          if (shouldPlay && playable[0]) {
            const first = prev.tracks[playable[0]]
            return {
              ...p,
              currentTrackId: playable[0],
              queue: playable,
              isPlaying: Boolean(first?.youtubeId),
              positionSec: 0,
              // Don't reopen the dock if the user hid it earlier.
              videoOpen: Boolean(first?.youtubeId) && (p.videoOpen || !p.currentTrackId),
              embedError: null,
              skipFailures: 0,
            }
          }

          if (!p.queue.length) return p
          const touchesPlaylist =
            (p.currentTrackId != null && shuffled.includes(p.currentTrackId)) ||
            p.queue.some((id) => shuffled.includes(id))
          if (!touchesPlaylist || playable.length < 2) return p
          const current =
            p.currentTrackId && playable.includes(p.currentTrackId) ? p.currentTrackId : playable[0]!
          const rest = playable.filter((id) => id !== current)
          return { ...p, queue: [current, ...rest], currentTrackId: current }
        })
      })

      return { ...prev, playlists }
    })
  }, [])

  const shuffleQueue = useCallback(() => {
    setPlayer((prev) => {
      if (prev.queue.length < 2) return prev
      const current = prev.currentTrackId
      const rest = shuffleIds(prev.queue.filter((id) => id !== current))
      const queue = current ? [current, ...rest] : rest
      return { ...prev, queue }
    })
  }, [])

  const playTrack = useCallback((track: Track, queue: string[] = []) => {
    const embedOk =
      Boolean(track.youtubeId) &&
      track.matchStatus !== 'unmatched' &&
      track.matchStatus !== 'embed_unavailable'
    setPlayer((prev) => ({
      ...prev,
      currentTrackId: track.id,
      queue: queue.length ? queue : [track.id],
      isPlaying: embedOk,
      positionSec: 0,
      // Open dock only on the first play in a session, or if it was already open.
      // After the user hits «Скрыть», keep it closed until they open it manually.
      videoOpen: embedOk && (prev.videoOpen || !prev.currentTrackId),
      embedError:
        track.matchStatus === 'unmatched'
          ? 'Для этого трека нет видео на YouTube'
          : track.matchStatus === 'embed_unavailable'
            ? 'YouTube заблокировал встроенный плеер. Открой ролик на YouTube или войди в Google в этом браузере'
            : null,
      skipFailures: 0,
    }))
  }, [])

  const togglePlay = useCallback(() => {
    setPlayer((prev) => {
      if (!prev.currentTrackId) return prev
      return { ...prev, isPlaying: !prev.isPlaying }
    })
  }, [])

  const setPlaying = useCallback((playing: boolean) => {
    setPlayer((prev) => ({ ...prev, isPlaying: playing }))
  }, [])

  const toggleRepeat = useCallback(() => {
    setPlayer((prev) => ({ ...prev, repeat: !prev.repeat }))
  }, [])

  const toggleVideo = useCallback(() => {
    setPlayer((prev) => ({ ...prev, videoOpen: !prev.videoOpen }))
  }, [])

  const closeVideo = useCallback(() => {
    setPlayer((prev) => ({ ...prev, videoOpen: false }))
  }, [])

  const skipNext = useCallback(() => {
    setPlayer((prev) => {
      if (!prev.queue.length || !prev.currentTrackId) return prev
      const idx = prev.queue.indexOf(prev.currentTrackId)
      const next = prev.queue[idx + 1] ?? (prev.repeat ? prev.queue[0] : null)
      if (!next) return { ...prev, isPlaying: false }
      return {
        ...prev,
        currentTrackId: next,
        positionSec: 0,
        isPlaying: true,
        embedError: null,
        // intentional user skip resets failure streak
        skipFailures: 0,
      }
    })
  }, [])

  const skipPrev = useCallback(() => {
    setPlayer((prev) => {
      if (!prev.queue.length || !prev.currentTrackId) return prev
      const idx = prev.queue.indexOf(prev.currentTrackId)
      const prevId = prev.queue[Math.max(0, idx - 1)]
      return {
        ...prev,
        currentTrackId: prevId,
        positionSec: 0,
        isPlaying: true,
        embedError: null,
        skipFailures: 0,
      }
    })
  }, [])

  const setPosition = useCallback((sec: number) => {
    setPlayer((prev) => ({ ...prev, positionSec: sec }))
  }, [])

  const clearEmbedError = useCallback(() => {
    setPlayer((prev) => ({ ...prev, embedError: null, skipFailures: 0 }))
  }, [])

  /**
   * Embed failure handler with runaway protection:
   * - marks failed track embed_unavailable
   * - advances at most EMBED_SKIP_CAP times
   * - never appends "similar" tracks to the queue
   * - backoff is applied by the player before calling this
   */
  const reportEmbedError = useCallback((message: string) => {
    setPlayer((prev) => {
      const failedId = prev.currentTrackId
      const failures = prev.skipFailures + 1
      const idx = failedId ? prev.queue.indexOf(failedId) : -1
      const canAdvance = failures <= EMBED_SKIP_CAP && idx >= 0 && idx < prev.queue.length - 1

      if (failedId) {
        queueMicrotask(() => {
          setLibrary((lib) => {
            const t = lib.tracks[failedId]
            if (!t?.youtubeId) return lib
            return {
              ...lib,
              tracks: {
                ...lib.tracks,
                [failedId]: {
                  ...t,
                  matchStatus: 'embed_unavailable',
                  matchNote: 'Видео YouTube недоступно в плеере',
                },
              },
            }
          })
        })
      }

      if (canAdvance) {
        const next = prev.queue[idx + 1]
        return {
          ...prev,
          skipFailures: failures,
          embedError: `${message}. Пробуем следующий трек (${failures}/${EMBED_SKIP_CAP})`,
          currentTrackId: next,
          positionSec: 0,
          isPlaying: true,
        }
      }

      return {
        ...prev,
        skipFailures: failures,
        isPlaying: false,
        embedError:
          failures > EMBED_SKIP_CAP
            ? `${message} · остановили автопереход после ${EMBED_SKIP_CAP} ошибок`
            : message,
      }
    })
  }, [])

  const value = useMemo(
    () => ({
      library,
      player,
      activeImport,
      importBusy,
      beginProgressiveImport,
      clearActiveImport,
      loadDemo,
      clearLibrary,
      replaceLibrary,
      getPlaylist,
      upsertFromImportJob,
      renamePlaylist,
      deletePlaylist,
      removeTrackFromPlaylist,
      shufflePlaylist,
      shuffleQueue,
      playTrack,
      togglePlay,
      setPlaying,
      toggleRepeat,
      toggleVideo,
      closeVideo,
      skipNext,
      skipPrev,
      setPosition,
      reportEmbedError,
      clearEmbedError,
    }),
    [
      library,
      player,
      activeImport,
      importBusy,
      beginProgressiveImport,
      clearActiveImport,
      loadDemo,
      clearLibrary,
      replaceLibrary,
      getPlaylist,
      upsertFromImportJob,
      renamePlaylist,
      deletePlaylist,
      removeTrackFromPlaylist,
      shufflePlaylist,
      shuffleQueue,
      playTrack,
      togglePlay,
      setPlaying,
      toggleRepeat,
      toggleVideo,
      closeVideo,
      skipNext,
      skipPrev,
      setPosition,
      reportEmbedError,
      clearEmbedError,
    ],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used within AppProvider')
  return ctx
}
