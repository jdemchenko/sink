import { Link } from 'react-router-dom'
import { artworkForTrack, CoverThumb, sharedArtworkUrls } from '../components/CoverThumb'
import { EmptyState } from '../components/EmptyState'
import { useApp } from '../lib/AppContext'
import '../components/ui.css'

export function LibraryPage() {
  const { library, loadDemo, clearLibrary, deletePlaylist } = useApp()
  const isEmpty = library.playlists.length === 0

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <h1 className="page__title">Библиотека</h1>
        <p className="page__lead">Плейлисты из импорта. Без входа они хранятся в этом браузере.</p>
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
