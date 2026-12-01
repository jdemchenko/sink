import { Link } from 'react-router-dom'
import { artworkForTrack, CoverThumb } from '../components/CoverThumb'
import { EmptyState } from '../components/EmptyState'
import { useApp } from '../lib/AppContext'
import '../components/ui.css'

export function QueuePage() {
  const { library, player, playTrack, shuffleQueue } = useApp()
  const tracks = player.queue.map((id) => library.tracks[id]).filter(Boolean)

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <h1 className="page__title">Очередь</h1>
        <p className="page__lead">Что играет дальше. Если видео не загрузилось, очередь сама не раздувается.</p>
        {tracks.length > 1 && (
          <div style={{ marginTop: '0.5rem' }}>
            <button type="button" className="btn btn--ghost" onClick={shuffleQueue}>
              Перемешать
            </button>
          </div>
        )}
      </header>

      {tracks.length === 0 ? (
        <EmptyState
          title="Очередь пуста"
          text="Выбери плейлист в библиотеке и нажми «Слушать»."
          actionLabel="Открыть библиотеку"
          actionTo="/app/library"
        />
      ) : (
        <ul className="list-plain anim-fade">
          {tracks.map((track, index) => {
            const isCurrent = track.id === player.currentTrackId
            return (
              <li key={`${track.id}-${index}`}>
                <button
                  type="button"
                  className="track-row"
                  onClick={() => track.youtubeId && playTrack(track, player.queue)}
                  disabled={!track.youtubeId}
                  aria-current={isCurrent ? 'true' : undefined}
                >
                  <CoverThumb url={artworkForTrack(track)} />
                  <span className="track-row__meta">
                    <span className="track-row__title">
                      {isCurrent ? '▶ ' : ''}
                      {track.title}
                    </span>
                    <span className="track-row__sub">
                      {track.artist}
                      {track.matchStatus === 'embed_unavailable' ? ' · видео недоступно' : ''}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}

      <p style={{ marginTop: '1.5rem' }}>
        <Link className="btn btn--ghost" to="/app/library">
          Назад к библиотеке
        </Link>
      </p>
    </div>
  )
}
