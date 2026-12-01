import { Link, useParams } from 'react-router-dom'
import { EmptyState } from '../components/EmptyState'
import { useApp } from '../lib/AppContext'
import '../components/ui.css'

function formatDuration(sec: number) {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function PlaylistPage() {
  const { id = '' } = useParams()
  const { library, getPlaylist, playTrack } = useApp()
  const playlist = getPlaylist(id)

  if (!playlist) {
    return (
      <div className="page">
        <EmptyState
          title="Плейлист не найден"
          text="Возможно, он был удалён или это чужая ссылка."
          actionLabel="К библиотеке"
          actionTo="/app/library"
        />
      </div>
    )
  }

  const tracks = playlist.trackIds.map((tid) => library.tracks[tid]).filter(Boolean)

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <p className="section-note">
          <Link to="/app/library">← Библиотека</Link>
        </p>
        <h1 className="page__title">{playlist.name}</h1>
        {playlist.description && <p className="page__lead">{playlist.description}</p>}
        {tracks.length > 0 && (
          <button
            type="button"
            className="btn btn--primary"
            style={{ marginTop: '0.5rem' }}
            onClick={() => playTrack(tracks[0], playlist.trackIds)}
          >
            Слушать
          </button>
        )}
      </header>

      {tracks.length === 0 ? (
        <EmptyState
          title="В плейлисте нет треков"
          text="Импортируй ссылку — треки появятся здесь."
          actionLabel="Импорт"
          actionTo="/app/import"
        />
      ) : (
        <ul className="list-plain anim-fade">
          {tracks.map((track) => (
            <li key={track.id}>
              <button
                type="button"
                className="track-row"
                onClick={() => playTrack(track, playlist.trackIds)}
              >
                <span className="track-row__thumb" aria-hidden="true" />
                <span className="track-row__meta">
                  <span className="track-row__title">{track.title}</span>
                  <span className="track-row__sub">{track.artist}</span>
                </span>
                <span className="section-note" style={{ flexShrink: 0 }}>
                  {formatDuration(track.durationSec)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
