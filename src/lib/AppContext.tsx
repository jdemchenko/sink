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
import {
  fetchLocalDeviceLibrary,
  persistTrackLyrics,
  saveLocalDeviceLibrary,
  startImport,
  stepImport,
} from './api'
import { normalizeLyrics } from './lyrics'
import {
  defaultPlayer,
  loadLibrary,
  loadPlayer,
  saveLibrary,
  savePlayer,
  seedDemoLibrary,
} from './storage'
import type { ImportJobClient, LibraryState, PlayerState, Playlist, Track } from './types'

/** Max consecutive embed auto-advances before pausing (manual next resets). */
export const EMBED_SKIP_CAP = 5

function trackHasEmbed(track: Track | undefined): boolean {
  return Boolean(track?.youtubeId && track.matchStatus !== 'unmatched')
}

/** Next queue item with a YouTube id (skips unmatched / missing). */
function findNextPlayableInQueue(
  queue: string[],
  fromIdx: number,
  tracks: Record<string, Track>,
): string | null {
  for (let i = fromIdx + 1; i < queue.length; i++) {
    const id = queue[i]!
    if (trackHasEmbed(tracks[id])) return id
  }
  return null
}

function dedupePlayableIds(ids: string[], tracks: Record<string, Track>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of ids) {
    if (!id || seen.has(id)) continue
    if (trackHasEmbed(tracks[id])) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

/**
 * Resolve an active playable queue for Next/Prev navigation.
 * Filters out unmatched/missing tracks and recovers from empty or single-track queues
 * (for example when tracks finished importing after playback began) by looking up the
 * containing playlist or the rest of the library.
 */
function resolvePlayableQueue(
  currentTrackId: string | null,
  queue: string[],
  lib: LibraryState,
): { playableQueue: string[]; recovered: boolean } {
  const fromQueue = dedupePlayableIds(queue, lib.tracks)
  const hasCurrent = !currentTrackId || fromQueue.includes(currentTrackId)
  if (fromQueue.length >= 2 && hasCurrent) {
    return { playableQueue: fromQueue, recovered: fromQueue.length !== queue.length }
  }

  const containingPlaylist = currentTrackId
    ? lib.playlists.find((p) => p.trackIds.includes(currentTrackId))
    : lib.playlists.find((p) => p.trackIds.some((id) => trackHasEmbed(lib.tracks[id])))
  if (containingPlaylist) {
    const fromPlaylist = dedupePlayableIds(containingPlaylist.trackIds, lib.tracks)
    if (fromPlaylist.length >= 2) {
      return { playableQueue: fromPlaylist, recovered: true }
    }
  }

  const allFromPlaylists = dedupePlayableIds(
    lib.playlists.flatMap((p) => p.trackIds),
    lib.tracks,
  )
  if (allFromPlaylists.length >= 2) {
    return { playableQueue: allFromPlaylists, recovered: true }
  }

  const allPlayable = dedupePlayableIds(Object.keys(lib.tracks), lib.tracks)
  if (allPlayable.length > fromQueue.length) {
    return { playableQueue: allPlayable, recovered: true }
  }

  return { playableQueue: fromQueue, recovered: fromQueue.length !== queue.length }
}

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
  /** Playlist CTA: turn shuffle ON and start playback — does not rewrite saved track order. */
  shufflePlaylist: (playlistId: string, opts?: { play?: boolean }) => void
  /** Sticky shuffle mode toggle (A1); second press clears. */
  toggleShuffle: () => void
  playTrack: (track: Track, queue?: string[]) => void
  togglePlay: () => void
  setPlaying: (playing: boolean) => void
  toggleRepeat: () => void
  toggleVideo: () => void
  closeVideo: () => void
  skipNext: (opts?: { autoAdvance?: boolean }) => void
  skipPrev: () => void
  setPosition: (sec: number) => void
  /** Seek within the current track (UI scrubber → YouTube seekTo). */
  seekTo: (sec: number) => void
  /** YoutubePlayer registers the live IFrame seekTo bridge. */
  registerYtSeek: (fn: ((sec: number) => void) | null) => void
  updateTrackDuration: (trackId: string, durationSec: number) => void
  replaceTrackYoutubeMatch: (
    trackId: string,
    match: {
      youtubeId: string
      youtubeTitle?: string
      durationSec?: number
      artworkUrl?: string
      matchNote?: string
    },
  ) => void
  reportEmbedError: (message: string, opts?: { stopHere?: boolean }) => void
  clearEmbedError: () => void
  lyricsTrackId: string | null
  openLyrics: (trackId: string, opts?: { followCurrent?: boolean }) => void
  closeLyrics: () => void
  setTrackLyrics: (trackId: string, lyrics: string | null | undefined) => void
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

/** Keep current first, shuffle the rest. */
function applyShuffleOrder(ordered: string[], currentId: string | null): string[] {
  if (ordered.length < 2) return [...ordered]
  if (!currentId || !ordered.includes(currentId)) return shuffleIds(ordered)
  return [currentId, ...shuffleIds(ordered.filter((id) => id !== currentId))]
}

/** Restore natural order after current track (Spotify-style turn-off). */
function restoreOrderedQueue(ordered: string[], currentId: string | null): string[] {
  if (!currentId || !ordered.includes(currentId)) return [...ordered]
  const idx = ordered.indexOf(currentId)
  return [currentId, ...ordered.slice(idx + 1), ...ordered.slice(0, idx)]
}

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: ReactNode }) {
  const [library, setLibrary] = useState<LibraryState>(() => loadLibrary())
  const [player, setPlayer] = useState<PlayerState>(() => loadPlayer())
  const [lyricsTarget, setLyricsTarget] = useState<{
    trackId: string
    followCurrent: boolean
  } | null>(null)
  const [activeImport, setActiveImport] = useState<ImportJobClient | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const importRunRef = useRef(0)
  const ytSeekRef = useRef<((sec: number) => void) | null>(null)
  const libraryRef = useRef(library)
  libraryRef.current = library

  const hydratedFromDeviceRef = useRef(false)
  const localSaveTimerRef = useRef<number | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const deviceLib = await fetchLocalDeviceLibrary()
      if (cancelled) return
      hydratedFromDeviceRef.current = true
      if (deviceLib) {
        const hasDevice = deviceLib.playlists.length > 0 || Object.keys(deviceLib.tracks).length > 0
        const hasLocal =
          libraryRef.current.playlists.length > 0 || Object.keys(libraryRef.current.tracks).length > 0
        if (hasDevice && !hasLocal) {
          libraryRef.current = deviceLib
          setLibrary(deviceLib)
        } else if (hasLocal && !hasDevice) {
          void saveLocalDeviceLibrary(libraryRef.current)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    saveLibrary(library)
    if (!hydratedFromDeviceRef.current) return
    if (localSaveTimerRef.current) window.clearTimeout(localSaveTimerRef.current)
    localSaveTimerRef.current = window.setTimeout(() => {
      void saveLocalDeviceLibrary(library)
    }, 350)
    return () => {
      if (localSaveTimerRef.current) window.clearTimeout(localSaveTimerRef.current)
    }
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
    setLyricsTarget(null)
  }, [])

  const replaceLibrary = useCallback((next: LibraryState) => {
    const normalized: LibraryState = {
      playlists: next.playlists || [],
      tracks: next.tracks || {},
    }
    libraryRef.current = normalized
    setLibrary(normalized)
    // Grow the active playback queue if the playlist being listened to received more playable
    // tracks via native import sync (mirrors upsertFromImportJob for embedded iOS imports).
    setPlayer((prev) => {
      if (!prev.currentTrackId) return prev
      const pl = normalized.playlists.find((p) => p.trackIds.includes(prev.currentTrackId!))
      if (!pl) return prev
      const playableIds = dedupePlayableIds(pl.trackIds, normalized.tracks)
      if (playableIds.length <= 1) return prev
      const orderedQueue = [...(prev.orderedQueue.length ? prev.orderedQueue : prev.queue)]
      let added = false
      for (const id of playableIds) {
        if (!orderedQueue.includes(id)) {
          orderedQueue.push(id)
          added = true
        }
      }
      if (!added) return prev
      const queue = prev.shuffle
        ? applyShuffleOrder(orderedQueue, prev.currentTrackId)
        : orderedQueue
      return { ...prev, orderedQueue, queue }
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
        const existingLyrics = prev.tracks[t.id]?.lyrics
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
          ...(existingLyrics ? { lyrics: existingLyrics } : {}),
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
          prev.queue.some((id) => playableIds.includes(id)) ||
          prev.orderedQueue.some((id) => playableIds.includes(id))
        if (!listeningHere) return prev
        const orderedQueue = [...(prev.orderedQueue.length ? prev.orderedQueue : prev.queue)]
        for (const id of playableIds) {
          if (!orderedQueue.includes(id)) orderedQueue.push(id)
        }
        if (
          orderedQueue.length === prev.orderedQueue.length &&
          orderedQueue.length === prev.queue.length
        ) {
          return prev
        }
        const queue = prev.shuffle
          ? applyShuffleOrder(orderedQueue, prev.currentTrackId)
          : orderedQueue
        return { ...prev, orderedQueue, queue }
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
    // C4: never rewrite saved playlist.trackIds — only the playback queue + mode.
    const lib = libraryRef.current
    const target = lib.playlists.find((p) => p.id === playlistId)
    if (!target) return

    const playable = dedupePlayableIds(target.trackIds, lib.tracks)
    if (playable.length < 1) return

    setPlayer((p) => {
      const orderedQueue = playable
      const startId = shouldPlay
        ? shuffleIds(playable)[0]!
        : p.currentTrackId && playable.includes(p.currentTrackId)
          ? p.currentTrackId
          : playable[0]!
      const queue = applyShuffleOrder(orderedQueue, startId)
      const first = lib.tracks[startId]
      const embedOk = Boolean(first?.youtubeId)
      return {
        ...p,
        shuffle: true,
        orderedQueue,
        currentTrackId: startId,
        queue,
        isPlaying: shouldPlay ? embedOk : p.isPlaying,
        positionSec: shouldPlay ? 0 : p.positionSec,
        // Don't reopen the dock if the user hid it earlier.
        videoOpen: shouldPlay ? embedOk && (p.videoOpen || !p.currentTrackId) : p.videoOpen,
        embedError: shouldPlay ? null : p.embedError,
        skipFailures: shouldPlay ? 0 : p.skipFailures,
      }
    })
  }, [])

  const playShuffledQueue = useCallback(
    (track: Track, shuffledQueue: string[], orderedQueue: string[]) => {
      const embedOk = trackHasEmbed(track)
      const tracksMap = { ...libraryRef.current.tracks, [track.id]: track }
      const cleanOrdered = dedupePlayableIds(orderedQueue.length ? orderedQueue : shuffledQueue, tracksMap)
      const cleanShuffled = dedupePlayableIds(shuffledQueue, tracksMap)
      const finalOrdered = cleanOrdered.length
        ? cleanOrdered.includes(track.id)
          ? cleanOrdered
          : [track.id, ...cleanOrdered]
        : [track.id]
      const finalQueue = cleanShuffled.length
        ? cleanShuffled[0] === track.id
          ? cleanShuffled
          : [track.id, ...cleanShuffled.filter((id) => id !== track.id)]
        : applyShuffleOrder(finalOrdered, track.id)

      setPlayer((prev) => ({
        ...prev,
        shuffle: true,
        currentTrackId: track.id,
        orderedQueue: finalOrdered,
        queue: finalQueue,
        isPlaying: embedOk,
        positionSec: 0,
        videoOpen: embedOk && (prev.videoOpen || !prev.currentTrackId),
        embedError:
          track.matchStatus === 'unmatched' || !track.youtubeId
            ? 'Для этого трека нет видео на YouTube'
            : null,
        skipFailures: 0,
      }))
    },
    [],
  )

  const toggleShuffle = useCallback(() => {
    setPlayer((prev) => {
      const ordered =
        prev.orderedQueue.length >= 2
          ? prev.orderedQueue
          : prev.queue.length >= 2
            ? prev.queue
            : []
      if (ordered.length < 2 && !prev.shuffle) return prev

      if (prev.shuffle) {
        const current =
          prev.currentTrackId && ordered.includes(prev.currentTrackId)
            ? prev.currentTrackId
            : ordered[0] || prev.currentTrackId
        return {
          ...prev,
          shuffle: false,
          orderedQueue: ordered.length ? ordered : prev.orderedQueue,
          currentTrackId: current,
          queue: ordered.length ? restoreOrderedQueue(ordered, current) : prev.queue,
        }
      }

      const current =
        prev.currentTrackId && ordered.includes(prev.currentTrackId)
          ? prev.currentTrackId
          : ordered[0]!
      return {
        ...prev,
        shuffle: true,
        orderedQueue: ordered,
        currentTrackId: current,
        queue: applyShuffleOrder(ordered, current),
      }
    })
  }, [])

  const playTrack = useCallback((track: Track, queue: string[] = []) => {
    // Device/bot-check variance: retry embeds even if a prior session marked
    // embed_unavailable — that status is not a Sink library defect.
    const embedOk = trackHasEmbed(track)
    const lib = libraryRef.current
    const fallbackPlaylist = !queue.length
      ? lib.playlists.find((p) => p.trackIds.includes(track.id))
      : undefined
    const rawQueue = queue.length
      ? queue
      : fallbackPlaylist?.trackIds.length
        ? fallbackPlaylist.trackIds
        : [track.id]
    const filteredPlayable = dedupePlayableIds(rawQueue, { ...lib.tracks, [track.id]: track })
    const cleanOrdered = filteredPlayable.length
      ? filteredPlayable.includes(track.id)
        ? filteredPlayable
        : [track.id, ...filteredPlayable]
      : [track.id]
    setPlayer((prev) => {
      // P1: if sticky shuffle is on, new playlist/context inherits shuffled order.
      const orderedQueue = cleanOrdered
      const activeQueue = prev.shuffle
        ? applyShuffleOrder(orderedQueue, track.id)
        : orderedQueue.includes(track.id)
          ? orderedQueue
          : [track.id, ...orderedQueue.filter((id) => id !== track.id)]
      return {
        ...prev,
        currentTrackId: track.id,
        orderedQueue,
        queue: activeQueue,
        isPlaying: embedOk,
        positionSec: 0,
        // Open dock only on the first play in a session, or if it was already open.
        // After the user hits «Скрыть», keep it closed until they open it manually.
        videoOpen: embedOk && (prev.videoOpen || !prev.currentTrackId),
        embedError:
          track.matchStatus === 'unmatched' || !track.youtubeId
            ? 'Для этого трека нет видео на YouTube'
            : null,
        // Manual track pick always resets the embed error budget.
        skipFailures: 0,
      }
    })
    if (track.youtubeId && track.matchStatus === 'embed_unavailable') {
      queueMicrotask(() => {
        setLibrary((lib) => {
          const t = lib.tracks[track.id]
          if (!t?.youtubeId) return lib
          return {
            ...lib,
            tracks: {
              ...lib.tracks,
              [track.id]: {
                ...t,
                matchStatus: 'matched',
                matchNote: t.matchNote || 'Найден на YouTube',
              },
            },
          }
        })
      })
    }
  }, [])

  const togglePlay = useCallback(() => {
    setPlayer((prev) => {
      if (!prev.currentTrackId) return prev
      const nextPlaying = !prev.isPlaying
      return {
        ...prev,
        isPlaying: nextPlaying,
        ...(nextPlaying ? { embedError: null, skipFailures: 0 } : {}),
      }
    })
  }, [])

  const setPlaying = useCallback((playing: boolean) => {
    setPlayer((prev) => ({
      ...prev,
      isPlaying: playing,
      ...(playing ? { embedError: null } : {}),
    }))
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

  const skipNext = useCallback((opts?: { autoAdvance?: boolean }) => {
    let restartCurrent = false
    setPlayer((prev) => {
      const { playableQueue, recovered } = resolvePlayableQueue(
        prev.currentTrackId,
        prev.queue,
        libraryRef.current,
      )
      if (!playableQueue.length) return prev
      const idx = prev.currentTrackId ? playableQueue.indexOf(prev.currentTrackId) : -1
      const canWrap = prev.repeat || (!opts?.autoAdvance && playableQueue.length > 1)
      let next: string | null = null
      if (idx >= 0 && idx + 1 < playableQueue.length) {
        next = playableQueue[idx + 1]!
      } else if (idx === -1) {
        next = playableQueue[0]!
      } else if (canWrap) {
        next = playableQueue[0]!
      }
      if (!next) {
        return {
          ...prev,
          ...(recovered
            ? {
                queue: playableQueue,
                orderedQueue: prev.orderedQueue.length >= playableQueue.length ? prev.orderedQueue : playableQueue,
              }
            : {}),
          isPlaying: false,
        }
      }
      if (next === prev.currentTrackId) restartCurrent = true
      return {
        ...prev,
        ...(recovered
          ? {
              queue: playableQueue,
              orderedQueue: prev.orderedQueue.length >= playableQueue.length ? prev.orderedQueue : playableQueue,
            }
          : {}),
        currentTrackId: next,
        positionSec: 0,
        isPlaying: true,
        embedError: null,
        // intentional user skip resets failure streak
        skipFailures: 0,
      }
    })
    if (restartCurrent) {
      queueMicrotask(() => {
        try {
          ytSeekRef.current?.(0)
        } catch {
          /* ignore */
        }
      })
    }
  }, [])

  const skipPrev = useCallback(() => {
    let restartCurrent = false
    setPlayer((prev) => {
      const { playableQueue, recovered } = resolvePlayableQueue(
        prev.currentTrackId,
        prev.queue,
        libraryRef.current,
      )
      if (!playableQueue.length) return prev
      const idx = prev.currentTrackId ? playableQueue.indexOf(prev.currentTrackId) : -1
      const prevId =
        idx > 0
          ? playableQueue[idx - 1]!
          : prev.repeat && playableQueue.length > 1
            ? playableQueue[playableQueue.length - 1]!
            : playableQueue[0]!
      if (prevId === prev.currentTrackId) restartCurrent = true
      return {
        ...prev,
        ...(recovered
          ? {
              queue: playableQueue,
              orderedQueue: prev.orderedQueue.length >= playableQueue.length ? prev.orderedQueue : playableQueue,
            }
          : {}),
        currentTrackId: prevId,
        positionSec: 0,
        isPlaying: true,
        embedError: null,
        skipFailures: 0,
      }
    })
    if (restartCurrent) {
      queueMicrotask(() => {
        try {
          ytSeekRef.current?.(0)
        } catch {
          /* ignore */
        }
      })
    }
  }, [])

  const setPosition = useCallback((sec: number) => {
    setPlayer((prev) => ({ ...prev, positionSec: sec }))
  }, [])

  const registerYtSeek = useCallback((fn: ((sec: number) => void) | null) => {
    ytSeekRef.current = fn
  }, [])

  const seekTo = useCallback((sec: number) => {
    const next = Math.max(0, Number.isFinite(sec) ? sec : 0)
    setPlayer((prev) => ({ ...prev, positionSec: next }))
    try {
      ytSeekRef.current?.(next)
    } catch {
      /* ignore */
    }
  }, [])

  const updateTrackDuration = useCallback((trackId: string, durationSec: number) => {
    const rounded = Math.round(durationSec)
    if (!Number.isFinite(rounded) || rounded <= 0) return
    setLibrary((prev) => {
      const existing = prev.tracks[trackId]
      if (!existing || existing.durationSec === rounded) return prev
      return {
        ...prev,
        tracks: {
          ...prev.tracks,
          [trackId]: { ...existing, durationSec: rounded },
        },
      }
    })
  }, [])

  const replaceTrackYoutubeMatch = useCallback(
    (
      trackId: string,
      match: {
        youtubeId: string
        youtubeTitle?: string
        durationSec?: number
        artworkUrl?: string
        matchNote?: string
      },
    ) => {
      const nextYoutubeId = match.youtubeId.trim()
      if (!nextYoutubeId) return
      setLibrary((prev) => {
        const existing = prev.tracks[trackId]
        if (!existing) return prev
        const nextDur =
          match.durationSec && Number.isFinite(match.durationSec) && match.durationSec > 0
            ? Math.round(match.durationSec)
            : existing.durationSec
        return {
          ...prev,
          tracks: {
            ...prev.tracks,
            [trackId]: {
              ...existing,
              youtubeId: nextYoutubeId,
              youtubeTitle: match.youtubeTitle || existing.youtubeTitle,
              durationSec: nextDur,
              artworkUrl: existing.artworkUrl || match.artworkUrl,
              matchStatus: 'matched',
              matchNote: match.matchNote || 'Встраиваемая версия на YouTube',
            },
          },
        }
      })
      setPlayer((prev) =>
        prev.currentTrackId === trackId
          ? { ...prev, embedError: null, skipFailures: 0, positionSec: 0, isPlaying: true }
          : prev,
      )
    },
    [],
  )

  const clearEmbedError = useCallback(() => {
    setPlayer((prev) => ({ ...prev, embedError: null, skipFailures: 0 }))
  }, [])

  /**
   * Embed failure handler with runaway protection:
   * - does NOT poison library matchStatus (device/cookies/bot-check variance)
   * - advances to the next playable matched track at most EMBED_SKIP_CAP times
   * - manual next / track pick resets skipFailures
   * - never appends "similar" tracks to the queue
   * - backoff is applied by the player before calling this
   */
  const reportEmbedError = useCallback((message: string, opts?: { stopHere?: boolean }) => {
    setPlayer((prev) => {
      if (opts?.stopHere) {
        return {
          ...prev,
          isPlaying: false,
          embedError: message,
        }
      }
      const failedId = prev.currentTrackId
      const failures = prev.skipFailures + 1
      const idx = failedId ? prev.queue.indexOf(failedId) : -1
      const next =
        idx >= 0 ? findNextPlayableInQueue(prev.queue, idx, libraryRef.current.tracks) : null
      const canAdvance = failures <= EMBED_SKIP_CAP && Boolean(next)

      if (canAdvance && next) {
        return {
          ...prev,
          skipFailures: failures,
          embedError: `${message} · следующий трек (${failures}/${EMBED_SKIP_CAP})`,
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
            ? `${message} · автопереход остановили после ${EMBED_SKIP_CAP} ошибок — нажмите «Следующий» или «Повтор»`
            : message,
      }
    })
  }, [])

  const openLyrics = useCallback((trackId: string, opts?: { followCurrent?: boolean }) => {
    setLyricsTarget({
      trackId,
      followCurrent: Boolean(opts?.followCurrent),
    })
  }, [])

  const closeLyrics = useCallback(() => {
    setLyricsTarget(null)
  }, [])

  const setTrackLyrics = useCallback((trackId: string, rawLyrics: string | null | undefined) => {
    const normalized = normalizeLyrics(rawLyrics)
    const snapshotTrack = libraryRef.current.tracks[trackId]
    if (snapshotTrack) {
      void persistTrackLyrics({
        trackId,
        title: snapshotTrack.title,
        artist: snapshotTrack.artist,
        lyrics: normalized ?? null,
      })
    }
    setLibrary((prev) => {
      const existing = prev.tracks[trackId]
      if (!existing) return prev
      if (normalized === existing.lyrics) return prev
      const nextTrack: Track = { ...existing }
      if (normalized) nextTrack.lyrics = normalized
      else delete nextTrack.lyrics
      return {
        ...prev,
        tracks: {
          ...prev.tracks,
          [trackId]: nextTrack,
        },
      }
    })
  }, [])

  const lyricsTrackId = lyricsTarget
    ? lyricsTarget.followCurrent && player.currentTrackId
      ? player.currentTrackId
      : lyricsTarget.trackId
    : null

  // Direct bridge for embedded iOS native player panel / mini-player / Lock Screen controls.
  const playerRef = useRef(player)
  const bridgeActionsRef = useRef({
    playTrack,
    playShuffledQueue,
    togglePlay,
    setPlaying,
    skipNext,
    skipPrev,
    seekTo,
    toggleShuffle,
    toggleRepeat,
    toggleVideo,
    closeVideo,
    shufflePlaylist,
    replaceLibrary,
    loadDemo,
    clearEmbedError,
  })
  useEffect(() => {
    playerRef.current = player
    bridgeActionsRef.current = {
      playTrack,
      playShuffledQueue,
      togglePlay,
      setPlaying,
      skipNext,
      skipPrev,
      seekTo,
      toggleShuffle,
      toggleRepeat,
      toggleVideo,
      closeVideo,
      shufflePlaylist,
      replaceLibrary,
      loadDemo,
      clearEmbedError,
    }
  }, [
    player,
    playTrack,
    playShuffledQueue,
    togglePlay,
    setPlaying,
    skipNext,
    skipPrev,
    seekTo,
    toggleShuffle,
    toggleRepeat,
    toggleVideo,
    closeVideo,
    shufflePlaylist,
    replaceLibrary,
    loadDemo,
    clearEmbedError,
  ])

  useEffect(() => {
    const w = window as unknown as Record<string, unknown>
    w.__sinkApp = {
      getState: () => ({ library: libraryRef.current, player: playerRef.current }),
      playTrackById: (trackId: string, queueIds?: string[], trackFallback?: Track) => {
        let track = libraryRef.current.tracks[trackId]
        if (!track && trackFallback && trackFallback.id === trackId) {
          const nextTracks = { ...libraryRef.current.tracks, [trackId]: trackFallback }
          const nextLib: LibraryState = {
            playlists: libraryRef.current.playlists,
            tracks: nextTracks,
          }
          libraryRef.current = nextLib
          bridgeActionsRef.current.replaceLibrary(nextLib)
          track = trackFallback
        }
        if (!track) return false
        bridgeActionsRef.current.playTrack(track, Array.isArray(queueIds) ? queueIds : undefined)
        return true
      },
      playShuffledQueue: (
        trackId: string,
        shuffledIds?: string[],
        orderedIds?: string[],
        trackFallback?: Track,
      ) => {
        let track = libraryRef.current.tracks[trackId]
        if (!track && trackFallback && trackFallback.id === trackId) {
          const nextTracks = { ...libraryRef.current.tracks, [trackId]: trackFallback }
          const nextLib: LibraryState = {
            playlists: libraryRef.current.playlists,
            tracks: nextTracks,
          }
          libraryRef.current = nextLib
          bridgeActionsRef.current.replaceLibrary(nextLib)
          track = trackFallback
        }
        if (!track) return false
        const shuffled = Array.isArray(shuffledIds) && shuffledIds.length ? shuffledIds : [trackId]
        const ordered = Array.isArray(orderedIds) && orderedIds.length ? orderedIds : shuffled
        bridgeActionsRef.current.playShuffledQueue(track, shuffled, ordered)
        return true
      },
      togglePlay: () => {
        const curId = playerRef.current.currentTrackId
        const curTrack = curId ? libraryRef.current.tracks[curId] : null
        if (!curTrack || !trackHasEmbed(curTrack)) {
          const pl = libraryRef.current.playlists.find((p) =>
            p.trackIds.some((id) => trackHasEmbed(libraryRef.current.tracks[id])),
          )
          const firstId =
            pl?.trackIds.find((id) => trackHasEmbed(libraryRef.current.tracks[id])) ??
            Object.values(libraryRef.current.tracks).find((t) => trackHasEmbed(t))?.id
          const first = firstId ? libraryRef.current.tracks[firstId] : null
          if (!first) return false
          bridgeActionsRef.current.playTrack(first, pl?.trackIds ?? [first.id])
          return true
        }
        bridgeActionsRef.current.togglePlay()
        return true
      },
      play: () => {
        const curId = playerRef.current.currentTrackId
        const curTrack = curId ? libraryRef.current.tracks[curId] : null
        if (!curTrack || !trackHasEmbed(curTrack)) {
          const pl = libraryRef.current.playlists.find((p) =>
            p.trackIds.some((id) => trackHasEmbed(libraryRef.current.tracks[id])),
          )
          const firstId =
            pl?.trackIds.find((id) => trackHasEmbed(libraryRef.current.tracks[id])) ??
            Object.values(libraryRef.current.tracks).find((t) => trackHasEmbed(t))?.id
          const first = firstId ? libraryRef.current.tracks[firstId] : null
          if (!first) return false
          bridgeActionsRef.current.playTrack(first, pl?.trackIds ?? [first.id])
          return true
        }
        bridgeActionsRef.current.setPlaying(true)
        return true
      },
      pause: () => {
        bridgeActionsRef.current.setPlaying(false)
        return true
      },
      nextTrack: () => {
        bridgeActionsRef.current.skipNext()
        return true
      },
      prevTrack: () => {
        bridgeActionsRef.current.skipPrev()
        return true
      },
      seekTo: (sec: number) => {
        bridgeActionsRef.current.seekTo(sec)
        return true
      },
      toggleShuffle: () => {
        bridgeActionsRef.current.toggleShuffle()
        return true
      },
      toggleRepeat: () => {
        bridgeActionsRef.current.toggleRepeat()
        return true
      },
      toggleVideo: () => {
        bridgeActionsRef.current.toggleVideo()
        return true
      },
      closeVideo: () => {
        bridgeActionsRef.current.closeVideo()
        return true
      },
      shufflePlaylist: (playlistId: string, play = true) => {
        bridgeActionsRef.current.shufflePlaylist(playlistId, { play })
        return true
      },
      replaceLibrary: (nextLib: LibraryState) => {
        libraryRef.current = nextLib
        bridgeActionsRef.current.replaceLibrary(nextLib)
        return true
      },
      loadDemo: () => {
        bridgeActionsRef.current.loadDemo()
        return true
      },
      clearEmbedError: () => {
        bridgeActionsRef.current.clearEmbedError()
        return true
      },
    }
    const ext = w.__sinkExtension as { onAppReady?: () => void } | undefined
    ext?.onAppReady?.()
    return () => {
      delete w.__sinkApp
    }
  }, [])

  useEffect(() => {
    const w = window as unknown as Record<string, unknown>
    const ext = w.__sinkExtension as
      | { onAppStateChanged?: (state: { library: LibraryState; player: PlayerState }) => void }
      | undefined
    ext?.onAppStateChanged?.({ library, player })
  }, [library, player])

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
      toggleShuffle,
      playTrack,
      togglePlay,
      setPlaying,
      toggleRepeat,
      toggleVideo,
      closeVideo,
      skipNext,
      skipPrev,
      setPosition,
      seekTo,
      registerYtSeek,
      updateTrackDuration,
      replaceTrackYoutubeMatch,
      reportEmbedError,
      clearEmbedError,
      lyricsTrackId,
      openLyrics,
      closeLyrics,
      setTrackLyrics,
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
      toggleShuffle,
      playTrack,
      togglePlay,
      setPlaying,
      toggleRepeat,
      toggleVideo,
      closeVideo,
      skipNext,
      skipPrev,
      setPosition,
      seekTo,
      registerYtSeek,
      updateTrackDuration,
      replaceTrackYoutubeMatch,
      reportEmbedError,
      clearEmbedError,
      lyricsTrackId,
      openLyrics,
      closeLyrics,
      setTrackLyrics,
    ],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used within AppProvider')
  return ctx
}
