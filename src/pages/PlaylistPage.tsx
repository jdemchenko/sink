import { useMemo } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { artworkForTrack, CoverThumb, sharedArtworkUrls } from '../components/CoverThumb'
import { EmptyState } from '../components/EmptyState'
import { useApp } from '../lib/AppContext'
import type { MatchStatus } from '../lib/types'
import '../components/ui.css'

function formatDuration(sec: number) {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

function statusLabel(status?: MatchStatus) {
  // Legacy stamp only — runtime embed fails no longer set this; still playable with youtubeId.
  if (status === 'embed_unavailable') return 'Повторить'
  if (status === 'unmatched') return 'Не найден'
  return ''
}

export function PlaylistPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const {
    library,
    getPlaylist,
    playTrack,
    shufflePlaylist,
    renamePlaylist,
    deletePlaylist,
    removeTrackFromPlaylist,
    lyricsTrackId,
    openLyrics,
    activeImport,
  } = useApp()
  const playlist = getPlaylist(id)
  const tracks = useMemo(
    () => (playlist ? playlist.trackIds.map((tid) => library.tracks[tid]).filter(Boolean) : []),
    [playlist, library.tracks],
  )
  const sharedArt = useMemo(() => sharedArtworkUrls(tracks), [tracks])
  const importingHere =
    activeImport &&
    activeImport.playlistId === id &&
    (activeImport.status === 'running' || activeImport.status === 'queued')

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

  // Embed failures are device-local — treat youtubeId tracks as playable even if a
  // prior session stamped embed_unavailable (bot-check / cookies variance).
  const matched = tracks.filter(
    (t) => t.youtubeId && (t.matchStatus === 'matched' || t.matchStatus === 'embed_unavailable'),
  )
  const unmatched = tracks.filter(
    (t) => t.matchStatus === 'unmatched' || (!t.youtubeId && t.matchStatus !== 'embed_unavailable'),
  )
  const playableQueue = matched.map((t) => t.id)
  const canPlayInApp = (t: (typeof tracks)[number]) =>
    Boolean(t.youtubeId) && t.matchStatus !== 'unmatched'
  const statsParts = [
    `На YouTube: ${matched.length}`,
    `без совпадения: ${unmatched.length}`,
  ].filter(Boolean)

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <p className="section-note">
          <Link to="/app/library">← Библиотека</Link>
        </p>
        <h1 className="page__title">{playlist.name}</h1>
        {playlist.description && <p className="page__lead">{playlist.description}</p>}
        <p className="section-note">{statsParts.join(' · ')}</p>
        {importingHere && (
          <p className="section-note" aria-live="polite">
            Импорт идёт: {activeImport.processed}/{activeImport.total || '…'} · найденные уже можно
            слушать
          </p>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.5rem' }}>
          {matched.length > 0 && (
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => playTrack(matched[0], playableQueue)}
            >
              {importingHere ? `Слушать найденные (${matched.length})` : 'Слушать'}
            </button>
          )}
          {matched.length > 1 && (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => shufflePlaylist(playlist.id, { play: true })}
            >
              Слушать вразнобой
            </button>
          )}
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              const name = window.prompt('Новое название', playlist.name)
              if (name?.trim()) renamePlaylist(playlist.id, name.trim())
            }}
          >
            Переименовать
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              deletePlaylist(playlist.id)
              navigate('/app/library')
            }}
          >
            Удалить
          </button>
        </div>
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
              <div className="track-row-wrap">
                <button
                  type="button"
                  className="track-row"
                  onClick={() => {
                    if (canPlayInApp(track)) playTrack(track, playableQueue)
                  }}
                  disabled={!canPlayInApp(track)}
                >
                  <CoverThumb url={artworkForTrack(track, sharedArt)} />
                  <span className="track-row__meta">
                    <span className="track-row__title">{track.title}</span>
                    <span className="track-row__sub">
                      {track.artist}
                      {track.matchStatus && track.matchStatus !== 'matched' && track.matchNote
                        ? ` · ${track.matchNote}`
                        : ''}
                    </span>
                  </span>
                  {statusLabel(track.matchStatus) ? (
                    <span className={`track-status track-status--${track.matchStatus || 'unknown'}`}>
                      {statusLabel(track.matchStatus)}
                    </span>
                  ) : null}
                  <span className="section-note" style={{ flexShrink: 0 }}>
                    {formatDuration(track.durationSec)}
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
                {track.youtubeId && (
                  <a
                    className="btn btn--ghost track-row__remove"
                    href={`https://www.youtube.com/watch?v=${track.youtubeId}`}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Открыть на YouTube"
                    title="Открыть на YouTube"
                  >
                    YT
                  </a>
                )}
                <button
                  type="button"
                  className="btn btn--ghost track-row__remove"
                  aria-label="Убрать трек"
                  onClick={() => removeTrackFromPlaylist(playlist.id, track.id)}
                >
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
