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
import type { LibraryState, PlayerState, Playlist, Track } from './types'

type AppContextValue = {
  library: LibraryState
  player: PlayerState
  loadDemo: () => void
  clearLibrary: () => void
  getPlaylist: (id: string) => Playlist | undefined
  playTrack: (track: Track, queue?: string[]) => void
  togglePlay: () => void
  toggleRepeat: () => void
  toggleVideo: () => void
  closeVideo: () => void
  skipNext: () => void
  skipPrev: () => void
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
    setLibrary(seedDemoLibrary())
  }, [])

  const clearLibrary = useCallback(() => {
    setLibrary({ playlists: [], tracks: {} })
    setPlayer(defaultPlayer())
  }, [])

  const getPlaylist = useCallback(
    (id: string) => library.playlists.find((p) => p.id === id),
    [library.playlists],
  )

  const playTrack = useCallback((track: Track, queue: string[] = []) => {
    setPlayer((prev) => ({
      ...prev,
      currentTrackId: track.id,
      queue: queue.length ? queue : [track.id],
      isPlaying: true,
      positionSec: 0,
      videoOpen: false,
    }))
  }, [])

  const togglePlay = useCallback(() => {
    setPlayer((prev) => {
      if (!prev.currentTrackId) return prev
      return { ...prev, isPlaying: !prev.isPlaying }
    })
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
      return { ...prev, currentTrackId: next, positionSec: 0, isPlaying: true }
    })
  }, [])

  const skipPrev = useCallback(() => {
    setPlayer((prev) => {
      if (!prev.queue.length || !prev.currentTrackId) return prev
      const idx = prev.queue.indexOf(prev.currentTrackId)
      const prevId = prev.queue[Math.max(0, idx - 1)]
      return { ...prev, currentTrackId: prevId, positionSec: 0, isPlaying: true }
    })
  }, [])

  const value = useMemo(
    () => ({
      library,
      player,
      loadDemo,
      clearLibrary,
      getPlaylist,
      playTrack,
      togglePlay,
      toggleRepeat,
      toggleVideo,
      closeVideo,
      skipNext,
      skipPrev,
    }),
    [
      library,
      player,
      loadDemo,
      clearLibrary,
      getPlaylist,
      playTrack,
      togglePlay,
      toggleRepeat,
      toggleVideo,
      closeVideo,
      skipNext,
      skipPrev,
    ],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used within AppProvider')
  return ctx
}
