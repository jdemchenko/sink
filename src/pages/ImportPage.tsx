import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { fetchImportJob, startImport } from '../lib/api'
import { useApp } from '../lib/AppContext'
import type { ImportJobClient } from '../lib/types'
import '../components/ui.css'
import './ImportPage.css'

export function ImportPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { upsertFromImportJob, loadDemo } = useApp()
  const [url, setUrl] = useState('')
  const [playlistName, setPlaylistName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [job, setJob] = useState<ImportJobClient | null>(null)
  const [busy, setBusy] = useState(false)
  const pollRef = useRef<number | null>(null)

  useEffect(() => {
    const fromQuery = params.get('url')
    if (!fromQuery) return
    // Never keep a rickroll / joke default in the field
    if (/dQw4w9WgXcQ/i.test(fromQuery)) {
      setError('Это служебная ссылка-заглушка. Вставь настоящий трек или плейлист.')
      return
    }
    setUrl(fromQuery)
  }, [params])

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current)
    }
  }, [])

  function stopPoll() {
    if (pollRef.current) {
      window.clearInterval(pollRef.current)
      pollRef.current = null
    }
  }

  function beginPoll(jobId: string) {
    stopPoll()
    pollRef.current = window.setInterval(async () => {
      try {
        const next = await fetchImportJob(jobId)
        setJob(next)
        if (next.tracks.length) {
          upsertFromImportJob(next)
        }
        if (next.status === 'succeeded' || next.status === 'failed') {
          stopPoll()
          setBusy(false)
          if (next.status === 'succeeded' && next.playlistId) {
            upsertFromImportJob(next)
          }
        }
      } catch (e) {
        stopPoll()
        setBusy(false)
        setError(e instanceof Error ? e.message : 'Ошибка опроса задачи')
      }
    }, 700)
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!url.trim()) {
      setError('Вставь публичную ссылку Spotify, Яндекс Музыки или плейлист YouTube.')
      return
    }
    setBusy(true)
    setJob(null)
    try {
      const created = await startImport(url.trim(), playlistName.trim())
      setJob(created)
      beginPoll(created.id)
    } catch (err) {
      setBusy(false)
      setError(err instanceof Error ? err.message : 'Не удалось начать импорт')
    }
  }

  const progress =
    job && job.total > 0 ? Math.min(100, Math.round((job.processed / job.total) * 100)) : job ? 8 : 0

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <h1 className="page__title">Импорт</h1>
        <p className="page__lead">
          Вставь публичную ссылку на трек, альбом или плейлист — найдём эти песни на YouTube и
          сохраним в библиотеку.
        </p>
      </header>

      <form className="import-form anim-rise-delay-1" onSubmit={onSubmit}>
        <label className="field">
          <span className="field__label">Ссылка Spotify, Яндекс или YouTube-плейлист</span>
          <input
            className="field__input"
            type="url"
            inputMode="url"
            placeholder="Ссылка на трек или плейлист"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value)
              setError(null)
            }}
            autoComplete="off"
            disabled={busy}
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
            disabled={busy}
          />
        </label>

        <button type="submit" className="btn btn--primary import-form__submit" disabled={busy}>
          {busy ? 'Импортируем…' : 'Вставить ссылку'}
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
              {job.processed}/{job.total || '…'}
            </span>
          </div>
          <div className="import-progress__bar" aria-hidden="true">
            <div
              className={`import-progress__fill ${job.status === 'running' ? 'is-pulse' : ''}`}
              style={{ width: `${Math.max(progress, job.status === 'queued' ? 6 : 0)}%` }}
            />
          </div>
          <p className="import-progress__msg">{job.message}</p>
          <p className="section-note">
            Найдено на YouTube: {job.matched} · без совпадения: {job.unmatched}
          </p>
          {job.status === 'succeeded' && job.playlistId && (
            <button
              type="button"
              className="btn btn--ink"
              onClick={() => navigate(`/app/library/${job.playlistId}`)}
            >
              Открыть плейлист
            </button>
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
          <li>Скопируй публичную ссылку Spotify / Яндекс или плейлист YouTube.</li>
          <li>Вставь сюда — без входа в чужие аккаунты.</li>
          <li>Слушай найденные треки через официальный плеер YouTube.</li>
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
