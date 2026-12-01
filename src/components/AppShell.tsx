import { Outlet, NavLink, useNavigate } from 'react-router-dom'
import { BrandMark } from './BrandMark'
import { MobileTabBar } from './MobileTabBar'
import { PlayerChrome } from './PlayerChrome'
import { useApp } from '../lib/AppContext'
import './AppShell.css'
import './ui.css'

export function AppShell() {
  const navigate = useNavigate()
  const {
    library,
    player,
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

  return (
    <div className="app-shell">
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

      <PlayerChrome
        track={track}
        queueTracks={queueTracks}
        isPlaying={player.isPlaying}
        shuffle={player.shuffle}
        repeat={player.repeat}
        positionSec={player.positionSec}
        queueCount={player.queue.length}
        videoOpen={player.videoOpen}
        embedError={player.embedError}
        onTogglePlay={togglePlay}
        onPrev={skipPrev}
        onNext={skipNext}
        onToggleShuffle={toggleShuffle}
        onToggleRepeat={toggleRepeat}
        onToggleVideo={toggleVideo}
        onCloseVideo={closeVideo}
        onSeek={seekTo}
        onOpenQueue={() => navigate('/app/queue')}
        onClearError={clearEmbedError}
      />
      <MobileTabBar />
    </div>
  )
}
