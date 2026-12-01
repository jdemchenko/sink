import { Link } from 'react-router-dom'
import { EmptyState } from '../components/EmptyState'
import { useApp } from '../lib/AppContext'
import '../components/ui.css'

export function LibraryPage() {
  const { library, loadDemo, clearLibrary } = useApp()
  const isEmpty = library.playlists.length === 0

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <h1 className="page__title">Библиотека</h1>
        <p className="page__lead">Твои плейлисты из импорта. Без входа они хранятся в этом браузере.</p>
      </header>

      {isEmpty ? (
        <EmptyState
          title="Пока пусто"
          text="Вставь ссылку Spotify или Яндекс — и здесь появится первый плейлист. Можно загрузить демо, чтобы посмотреть оболочку."
          actionLabel="Перейти к импорту"
          actionTo="/app/import"
          secondaryLabel="Загрузить демо"
          onSecondary={loadDemo}
        />
      ) : (
        <div className="anim-fade">
          <ul className="list-plain">
            {library.playlists.map((pl) => (
              <li key={pl.id}>
                <Link className="playlist-row" to={`/app/library/${pl.id}`}>
                  <span className="playlist-row__thumb" aria-hidden="true" />
                  <span className="playlist-row__meta">
                    <span className="playlist-row__title">{pl.name}</span>
                    <span className="playlist-row__sub">
                      {pl.trackIds.length}{' '}
                      {pl.trackIds.length === 1 ? 'трек' : pl.trackIds.length < 5 ? 'трека' : 'треков'}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Link className="btn btn--primary" to="/app/import">
              Добавить ещё
            </Link>
            <button type="button" className="btn btn--ghost" onClick={clearLibrary}>
              Очистить
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
