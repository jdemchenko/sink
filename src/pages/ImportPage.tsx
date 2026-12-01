import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useApp } from '../lib/AppContext'
import '../components/ui.css'
import './ImportPage.css'

export function ImportPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const {
    library,
    activeImport,
    importBusy,
    beginProgressiveImport,
    playTrack,
    loadDemo,
  } = useApp()
  const [url, setUrl] = useState('')
  const [playlistName, setPlaylistName] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const fromQuery = params.get('url')
    if (!fromQuery) return
    if (/dQw4w9WgXcQ/i.test(fromQuery)) {
      setError('Это служебная ссылка-заглушка. Вставь настоящий трек или плейлист.')
      return
    }
    setUrl(fromQuery)
  }, [params])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!url.trim()) {
      setError('Вставь публичную ссылку Spotify, Яндекс Музыки или YouTube (трек или плейлист).')
      return
    }
    try {
      const job = await beginProgressiveImport(url.trim(), playlistName.trim())
      if (job.status === 'failed') {
        setError(job.error || job.message || 'Импорт не удался')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось начать импорт')
    }
  }

  const job = activeImport
  const progress =
    job && job.total > 0 ? Math.min(100, Math.round((job.processed / job.total) * 100)) : job ? 8 : 0
  const playlist = job?.playlistId ? library.playlists.find((p) => p.id === job.playlistId) : undefined
  const playable =
    playlist?.trackIds
      .map((id) => library.tracks[id])
      .filter((t) => t?.matchStatus === 'matched' && t.youtubeId) || []

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <h1 className="page__title">Импорт</h1>
        <p className="page__lead">
          Вставь публичную ссылку на трек, альбом или плейлист Spotify / Яндекс, либо видео или
          плейлист YouTube — найдём песни для прослушивания. Уже найденные можно слушать, пока
          остальные ещё подтягиваются.
        </p>
      </header>

      <form className="import-form anim-rise-delay-1" onSubmit={onSubmit}>
        <label className="field">
          <span className="field__label">Ссылка Spotify, Яндекс или YouTube</span>
          <input
            className="field__input"
            type="url"
            inputMode="url"
            placeholder="Трек, альбом, плейлист или видео YouTube"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value)
              setError(null)
            }}
            autoComplete="off"
            disabled={importBusy}
          />
        </label>

        <label className="field">
          <span className="field__label">Название плейлиста (необязательно)</span>
          <input
            className="field__input"
            type="text"
            value={playlistName}
            placeholder="Как в источнике"
            onChange={(e) => setPlaylistName(e.target.value)}
            maxLength={80}
            disabled={importBusy}
          />
        </label>

        <button type="submit" className="btn btn--primary import-form__submit" disabled={importBusy}>
          {importBusy ? 'Импортируем…' : 'Вставить ссылку'}
        </button>

        {error && (
          <p className="import-form__error" role="alert">
            {error}
          </p>
        )}
      </form>

      {job && (
        <section className="import-progress anim-fade" aria-live="polite">
          <div className="import-progress__head">
            <strong>{job.playlistName || 'Импорт'}</strong>
            <span>
              {job.processed}/{job.total || '…'} · {progress}%
            </span>
          </div>
          <div
            className="import-progress__bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            aria-label="Прогресс импорта"
          >
            <div
              className={`import-progress__fill ${job.status === 'running' || job.status === 'queued' ? 'is-pulse' : ''}`}
              style={{ width: `${Math.max(progress, job.status === 'queued' ? 6 : 0)}%` }}
            />
          </div>
          <p className="import-progress__msg">{job.message}</p>
          <p className="section-note">
            Найдено на YouTube: {job.matched} · без совпадения: {job.unmatched}
            {job.status === 'running' || job.status === 'queued' ? ' · импорт продолжается' : ''}
          </p>

          <div className="import-progress__actions">
            {playable.length > 0 && (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => playTrack(playable[0]!, playable.map((t) => t!.id))}
              >
                Слушать найденные ({playable.length})
              </button>
            )}
            {job.playlistId && (
              <button
                type="button"
                className="btn btn--ink"
                onClick={() => navigate(`/app/library/${job.playlistId}`)}
              >
                {job.status === 'succeeded' ? 'Открыть плейлист' : 'Открыть уже импортированное'}
              </button>
            )}
          </div>

          {playable.length > 0 && (job.status === 'running' || job.status === 'queued') && (
            <ul className="import-progress__preview list-plain">
              {playable.slice(-5).map((t) => (
                <li key={t!.id}>
                  <button
                    type="button"
                    className="import-progress__playrow"
                    onClick={() => playTrack(t!, playable.map((x) => x!.id))}
                  >
                    <span className="import-progress__playrow-title">
                      {t!.title}
                      <small>{t!.artist}</small>
                    </span>
                    <span className="section-note">▶</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {job.status === 'failed' && job.error && (
            <p className="import-form__error" role="alert">
              {job.error}
            </p>
          )}
        </section>
      )}

      <section className="import-aside anim-rise-delay-2" aria-label="Подсказка">
        <h2 className="import-aside__title">Как это работает</h2>
        <ol className="import-aside__steps">
          <li>Скопируй публичную ссылку Spotify / Яндекс или YouTube (трек или плейлист).</li>
          <li>Вставь сюда — без входа в чужие аккаунты.</li>
          <li>Слушай уже найденные треки, пока остальные ещё ищутся.</li>
        </ol>
        <p className="section-note">
          Пример плейлистов — только чтобы посмотреть, как выглядит библиотека, не вместо импорта.{' '}
          <button type="button" className="linkish" onClick={loadDemo}>
            Показать пример
          </button>
          {' · '}
          <Link to="/app/library">Библиотека</Link>
        </p>
      </section>
    </div>
  )
}
