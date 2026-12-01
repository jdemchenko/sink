import { useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import '../components/ui.css'
import './ImportPage.css'

export function ImportPage() {
  const [params] = useSearchParams()
  const [url, setUrl] = useState('')
  const [playlistName, setPlaylistName] = useState('Мой сборник')
  const [hint, setHint] = useState<string | null>(null)

  useEffect(() => {
    const fromQuery = params.get('url')
    if (fromQuery) setUrl(fromQuery)
  }, [params])

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!url.trim()) {
      setHint('Вставь публичную ссылку Spotify или Яндекс Музыки.')
      return
    }
    setHint('Импорт заработает в следующей версии. Ссылка сохранена в форме — можешь вернуться позже.')
  }

  return (
    <div className="page">
      <header className="page__header anim-rise">
        <h1 className="page__title">Импорт</h1>
        <p className="page__lead">
          Вставь публичную ссылку на трек, альбом или плейлист — мы найдём эти песни на YouTube и
          соберём их в библиотеку.
        </p>
      </header>

      <form className="import-form anim-rise-delay-1" onSubmit={onSubmit}>
        <label className="field">
          <span className="field__label">Ссылка Spotify или Яндекс</span>
          <input
            className="field__input"
            type="url"
            inputMode="url"
            placeholder="Ссылка на трек или плейлист"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value)
              setHint(null)
            }}
            autoComplete="off"
          />
        </label>

        <label className="field">
          <span className="field__label">Название нового плейлиста</span>
          <input
            className="field__input"
            type="text"
            value={playlistName}
            onChange={(e) => setPlaylistName(e.target.value)}
            maxLength={80}
          />
        </label>

        <button type="submit" className="btn btn--primary import-form__submit">
          Вставить ссылку
        </button>

        {hint && <p className="import-form__hint" role="status">{hint}</p>}
      </form>

      <section className="import-aside anim-rise-delay-2" aria-label="Подсказка">
        <h2 className="import-aside__title">Как это работает</h2>
        <ol className="import-aside__steps">
          <li>Открой плейлист в Spotify или Яндекс Музыке и скопируй ссылку.</li>
          <li>Вставь её сюда — без входа в чужие аккаунты.</li>
          <li>Слушай найденные треки через официальный плеер YouTube.</li>
        </ol>
        <p className="section-note">Пока идёт сборка — импорт ещё не подключён. Оболочка и форма уже на месте.</p>
      </section>
    </div>
  )
}
