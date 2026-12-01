import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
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
  loadDemo: () => void
  clearLibrary: () => void
  replaceLibrary: (next: LibraryState) => void
  getPlaylist: (id: string) => Playlist | undefined
  upsertFromImportJob: (job: ImportJobClient) => string
  renamePlaylist: (id: string, name: string) => void
  deletePlaylist: (id: string) => void
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void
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

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: ReactNode }) {
  const [library, setLibrary] = useState<LibraryState>(() => loadLibrary())
  const [player, setPlayer] = useState<PlayerState>(() => loadPlayer())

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
    return plId
  }, [])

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

  const playTrack = useCallback((track: Track, queue: string[] = []) => {
    setPlayer((prev) => ({
      ...prev,
      currentTrackId: track.id,
      queue: queue.length ? queue : [track.id],
      isPlaying: Boolean(track.youtubeId),
      positionSec: 0,
      videoOpen: Boolean(track.youtubeId),
      embedError:
        track.matchStatus === 'unmatched'
          ? 'Для этого трека нет видео на YouTube'
          : track.matchStatus === 'embed_unavailable'
            ? 'Видео недоступно'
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
      loadDemo,
      clearLibrary,
      replaceLibrary,
      getPlaylist,
      upsertFromImportJob,
      renamePlaylist,
      deletePlaylist,
      removeTrackFromPlaylist,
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
      loadDemo,
      clearLibrary,
      replaceLibrary,
      getPlaylist,
      upsertFromImportJob,
      renamePlaylist,
      deletePlaylist,
      removeTrackFromPlaylist,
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
