import { useMemo, useState } from 'react'
import { Outlet, NavLink, useNavigate } from 'react-router-dom'
import { BrandMark } from './BrandMark'
import { artworkForTrack, sharedArtworkUrls } from './CoverThumb'
import { LyricsSheet } from './LyricsSheet'
import { MobileTabBar } from './MobileTabBar'
import { PlayerChrome } from './PlayerChrome'
import { useApp } from '../lib/AppContext'
import './AppShell.css'
import './ui.css'

const PLAYER_HIDDEN_STORAGE_KEY = 'sink.playerHidden'

function readPlayerHiddenPref(): boolean {
  try {
    return window.localStorage.getItem(PLAYER_HIDDEN_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function AppShell() {
  const navigate = useNavigate()
  const [playerHidden, setPlayerHidden] = useState<boolean>(readPlayerHiddenPref)
  const {
    library,
    player,
    lyricsTrackId,
    openLyrics,
    closeLyrics,
    setTrackLyrics,
    togglePlay,
    toggleShuffle,
    toggleRepeat,
    toggleVideo,
    closeVideo,
    skipNext,
    skipPrev,
    seekTo,
    clearEmbedError,
  } = useApp()

  const track = player.currentTrackId ? library.tracks[player.currentTrackId] ?? null : null
  const queueTracks = player.queue.map((id) => library.tracks[id]).filter(Boolean)
  const lyricsTrack = lyricsTrackId ? library.tracks[lyricsTrackId] ?? null : null
  const allTracks = useMemo(() => Object.values(library.tracks), [library.tracks])
  const sharedArt = useMemo(() => sharedArtworkUrls(allTracks), [allTracks])
  const lyricsCoverUrl = lyricsTrack ? artworkForTrack(lyricsTrack, sharedArt) : undefined
  const lyricsOpenForCurrent = Boolean(track && lyricsTrack && lyricsTrack.id === track.id)

  function handleToggleCurrentLyrics() {
    if (!track) return
    if (lyricsOpenForCurrent) {
      closeLyrics()
    } else {
      openLyrics(track.id, { followCurrent: true })
    }
  }

  function handleTogglePlayerHidden() {
    setPlayerHidden((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(PLAYER_HIDDEN_STORAGE_KEY, next ? '1' : '0')
      } catch {
        // Ignore storage quota / privacy mode failures
      }
      return next
    })
  }

  return (
    <div className={`app-shell ${playerHidden ? 'is-player-hidden' : ''}`}>
      <a className="skip-link" href="#main">
        К содержимому
      </a>
      <header className="app-topbar">
        <BrandMark size="nav" to="/" />
        <nav className="app-topbar__nav" aria-label="Разделы приложения">
          <NavLink to="/app/import" className={({ isActive }) => `app-topbar__link ${isActive ? 'is-active' : ''}`}>
            Импорт
          </NavLink>
          <NavLink to="/app/library" className={({ isActive }) => `app-topbar__link ${isActive ? 'is-active' : ''}`}>
            Библиотека
          </NavLink>
          <NavLink to="/login" className={({ isActive }) => `app-topbar__link ${isActive ? 'is-active' : ''}`}>
            Профиль
          </NavLink>
        </nav>
      </header>

      <main id="main" className="app-shell__main" tabIndex={-1}>
        <Outlet />
      </main>

      <LyricsSheet
        track={lyricsTrack}
        coverUrl={lyricsCoverUrl}
        onSave={(id, text) => setTrackLyrics(id, text)}
        onClear={(id) => setTrackLyrics(id, null)}
        onPinTrack={(id) => openLyrics(id, { followCurrent: false })}
        onClose={closeLyrics}
      />

      <PlayerChrome
        track={track}
        queueTracks={queueTracks}
        isPlaying={player.isPlaying}
        shuffle={player.shuffle}
        repeat={player.repeat}
        positionSec={player.positionSec}
        queueCount={player.queue.length}
        videoOpen={player.videoOpen}
        lyricsOpen={lyricsOpenForCurrent}
        embedError={player.embedError}
        hidden={playerHidden}
        onToggleHidden={handleTogglePlayerHidden}
        onTogglePlay={togglePlay}
        onPrev={skipPrev}
        onNext={() => skipNext()}
        onToggleShuffle={toggleShuffle}
        onToggleRepeat={toggleRepeat}
        onToggleVideo={toggleVideo}
        onCloseVideo={closeVideo}
        onToggleLyrics={handleToggleCurrentLyrics}
        onSeek={seekTo}
        onOpenQueue={() => navigate('/app/queue')}
        onClearError={clearEmbedError}
      />
      <MobileTabBar />
    </div>
  )
}
