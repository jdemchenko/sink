import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { artworkForTrack, CoverThumb, sharedArtworkUrls } from '../components/CoverThumb'
import { EmptyState } from '../components/EmptyState'
import { useApp } from '../lib/AppContext'
import type { Track } from '../lib/types'
import '../components/ui.css'

function formatDuration(sec: number) {
  if (!Number.isFinite(sec) || sec <= 0) return '--:--'
  const total = Math.round(sec)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function LibraryPage() {
  const { library, player, playTrack, loadDemo, clearLibrary, deletePlaylist } = useApp()
  const [viewMode, setViewMode] = useState<'playlists' | 'all'>('playlists')
  const [query, setQuery] = useState('')

  const allTracks = useMemo<Track[]>(() => {
    const seen = new Set<string>()
    const result: Track[] = []
    for (const pl of library.playlists) {
      for (const tid of pl.trackIds) {
        if (seen.has(tid)) continue
        const t = library.tracks[tid]
        if (t) {
          seen.add(tid)
          result.push(t)
        }
      }
    }
    const remaining = Object.values(library.tracks)
      .filter((t) => !seen.has(t.id))
      .sort((a, b) => a.title.localeCompare(b.title))
    return [...result, ...remaining]
  }, [library.playlists, library.tracks])

  const filteredAllTracks = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return allTracks
    return allTracks.filter(
      (t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q),
    )
  }, [allTracks, query])

  const sharedAllArt = useMemo(() => sharedArtworkUrls(filteredAllTracks), [filteredAllTracks])
  const canPlayInApp = (t: Track) => Boolean(t.youtubeId) && t.matchStatus !== 'unmatched'
  const playableAllTracks = useMemo(() => filteredAllTracks.filter(canPlayInApp), [filteredAllTracks])
  const playableAllQueue = useMemo(() => playableAllTracks.map((t) => t.id), [playableAllTracks])

  const isEmpty = library.playlists.length === 0 && allTracks.length === 0

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <h1 className="page__title">Библиотека</h1>
        <p className="page__lead">Плейлисты и все треки из импорта. Без входа они хранятся на этом устройстве.</p>
        {!isEmpty && (
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.85rem' }}>
            <button
              type="button"
              className={`btn ${viewMode === 'playlists' ? 'btn--primary' : 'btn--ghost'}`}
              onClick={() => setViewMode('playlists')}
            >
              Плейлисты ({library.playlists.length})
            </button>
            <button
              type="button"
              className={`btn ${viewMode === 'all' ? 'btn--primary' : 'btn--ghost'}`}
              onClick={() => setViewMode('all')}
            >
              Все треки ({allTracks.length})
            </button>
          </div>
        )}
      </header>

      {isEmpty ? (
        <EmptyState
          title="Пока пусто"
          text="Вставь ссылку Spotify или Яндекс — здесь появится первый плейлист. Пример можно открыть отдельно — это не замена импорту."
          actionLabel="Перейти к импорту"
          actionTo="/app/import"
          secondaryLabel="Показать пример"
          onSecondary={loadDemo}
        />
      ) : viewMode === 'all' ? (
        <div className="anim-fade">
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.9rem' }}>
            <input
              type="search"
              className="input"
              placeholder="Поиск по всем трекам…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ flex: '1 1 200px' }}
            />
            <button
              type="button"
              className="btn btn--primary"
              disabled={playableAllTracks.length === 0}
              onClick={() => {
                if (playableAllTracks[0]) {
                  playTrack(playableAllTracks[0], playableAllQueue)
                }
              }}
            >
              Слушать все
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={playableAllTracks.length === 0}
              onClick={() => {
                if (playableAllTracks.length === 0) return
                const shuffled = [...playableAllTracks].sort(() => Math.random() - 0.5)
                playTrack(shuffled[0]!, shuffled.map((t) => t.id))
              }}
            >
              Перемешать
            </button>
          </div>

          {filteredAllTracks.length === 0 ? (
            <p className="section-note">По запросу «{query}» ничего не найдено.</p>
          ) : (
            <ul className="list-plain">
              {filteredAllTracks.map((track) => {
                const playable = canPlayInApp(track)
                const isCurrent = player.currentTrackId === track.id
                return (
                  <li key={track.id}>
                    <div className="track-row-wrap">
                      <button
                        type="button"
                        className="track-row"
                        onClick={() => {
                          if (playable) playTrack(track, playableAllQueue)
                        }}
                        disabled={!playable}
                      >
                        <CoverThumb url={artworkForTrack(track, sharedAllArt)} />
                        <span className="track-row__meta">
                          <span
                            className="track-row__title"
                            style={isCurrent ? { color: 'var(--accent)' } : undefined}
                          >
                            {track.title}
                          </span>
                          <span className="track-row__sub">{track.artist}</span>
                        </span>
                        <span className="section-note" style={{ flexShrink: 0 }}>
                          {formatDuration(track.durationSec)}
                        </span>
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="anim-fade">
          <ul className="list-plain">
            {library.playlists.map((pl) => {
              const plTracks = pl.trackIds.map((id) => library.tracks[id]).filter(Boolean)
              const sharedArt = sharedArtworkUrls(plTracks)
              const coverTrack = plTracks.find((t) => artworkForTrack(t, sharedArt))
              return (
              <li key={pl.id}>
                <div className="playlist-row-wrap">
                  <Link className="playlist-row" to={`/app/library/${pl.id}`}>
                    <CoverThumb
                      className="playlist-row__thumb"
                      url={coverTrack ? artworkForTrack(coverTrack, sharedArt) : undefined}
                    />
                    <span className="playlist-row__meta">
                      <span className="playlist-row__title">{pl.name}</span>
                      <span className="playlist-row__sub">
                        {pl.trackIds.length}{' '}
                        {pl.trackIds.length === 1 ? 'трек' : pl.trackIds.length < 5 ? 'трека' : 'треков'}
                        {pl.platform === 'spotify'
                          ? ' · Spotify'
                          : pl.platform === 'yandex'
                            ? ' · Яндекс'
                            : pl.platform === 'youtube'
                              ? ' · YouTube'
                              : pl.platform === 'demo'
                                ? ' · пример'
                                : ''}
                      </span>
                    </span>
                  </Link>
                  <button
                    type="button"
                    className="btn btn--ghost playlist-row__delete"
                    aria-label={`Удалить ${pl.name}`}
                    onClick={() => deletePlaylist(pl.id)}
                  >
                    Удалить
                  </button>
                </div>
              </li>
            )})}
          </ul>
          <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Link className="btn btn--primary" to="/app/import">
              Импортировать ещё
            </Link>
            <button type="button" className="btn btn--ghost" onClick={loadDemo}>
              Пример
            </button>
            <button type="button" className="btn btn--ghost" onClick={clearLibrary}>
              Очистить всё
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
