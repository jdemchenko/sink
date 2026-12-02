import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { artworkForTrack, CoverThumb, sharedArtworkUrls } from '../components/CoverThumb'
import { EmptyState } from '../components/EmptyState'
import { useApp } from '../lib/AppContext'
import '../components/ui.css'

export function QueuePage() {
  const { library, player, playTrack, toggleShuffle, lyricsTrackId, openLyrics } = useApp()
  // C3: queue page always shows the actual playback order.
  const tracks = player.queue.map((id) => library.tracks[id]).filter(Boolean)
  const sharedArt = useMemo(() => sharedArtworkUrls(tracks), [tracks])
  const canToggleShuffle = tracks.length > 1 || player.shuffle

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <h1 className="page__title">Очередь</h1>
        <p className="page__lead">Что играет дальше. Если видео не загрузилось, очередь сама не раздувается.</p>
        {canToggleShuffle && (
          <div style={{ marginTop: '0.5rem' }}>
            <button
              type="button"
              className={`btn btn--ghost ${player.shuffle ? 'is-active' : ''}`}
              onClick={toggleShuffle}
              aria-pressed={player.shuffle}
            >
              {player.shuffle ? 'Перемешивание вкл' : 'Перемешать'}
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
                <div className="track-row-wrap">
                  <button
                    type="button"
                    className="track-row"
                    onClick={() => track.youtubeId && playTrack(track, player.orderedQueue.length ? player.orderedQueue : player.queue)}
                    disabled={!track.youtubeId}
                    aria-current={isCurrent ? 'true' : undefined}
                  >
                    <CoverThumb url={artworkForTrack(track, sharedArt)} />
                    <span className="track-row__meta">
                      <span className="track-row__title">
                        {isCurrent ? '▶ ' : ''}
                        {track.title}
                      </span>
                      <span className="track-row__sub">
                        {track.artist}
                        {track.matchStatus === 'unmatched' ? ' · нет на YouTube' : ''}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`btn btn--ghost track-row__lyrics ${track.lyrics ? 'has-lyrics' : ''} ${lyricsTrackId === track.id ? 'is-active' : ''}`}
                    aria-label={`Слова: ${track.title}`}
                    onClick={() => openLyrics(track.id)}
                  >
                    Слова
                  </button>
                </div>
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
