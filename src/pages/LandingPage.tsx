import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { BrandMark } from '../components/BrandMark'
import '../components/ui.css'
import './LandingPage.css'

export function LandingPage() {
  const navigate = useNavigate()
  const [url, setUrl] = useState('')

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const trimmed = url.trim()
    navigate(trimmed ? `/app/import?url=${encodeURIComponent(trimmed)}` : '/app/import')
  }

  return (
    <div className="landing">
      <header className="landing__nav">
        <BrandMark size="compact" to="/" />
        <div className="landing__nav-actions">
          <Link className="btn btn--ghost" to="/app/library">
            Библиотека
          </Link>
          <Link className="btn btn--ink" to="/login">
            Войти
          </Link>
        </div>
      </header>

      <section className="landing__hero page--landing">
        <div className="landing__visual" aria-hidden="true">
          <div className="landing__orb landing__orb--a" />
          <div className="landing__orb landing__orb--b" />
          <svg className="landing__waves" viewBox="0 0 640 360" fill="none">
            <path
              className="landing__wave landing__wave--1"
              d="M40 210c80-110 160-110 240 0s160 110 240 0"
              stroke="currentColor"
              strokeWidth="18"
              strokeLinecap="round"
            />
            <path
              className="landing__wave landing__wave--2"
              d="M80 250c70-80 140-80 210 0s140 80 210 0"
              stroke="currentColor"
              strokeWidth="12"
              strokeLinecap="round"
            />
            <circle className="landing__node landing__node--in" cx="90" cy="210" r="14" />
            <circle className="landing__node landing__node--out" cx="550" cy="210" r="18" />
          </svg>
        </div>

        <div className="landing__copy">
          <div className="anim-rise">
            <BrandMark size="hero" to="" />
          </div>
          <p className="landing__tagline anim-rise-delay-1">
            Вставил ссылку Spotify или Яндекс — получил плейлист на YouTube.
          </p>
          <form className="landing__form anim-rise-delay-2" onSubmit={onSubmit}>
            <label className="field">
              <span className="sr-only">Ссылка на плейлист или трек</span>
              <input
                className="field__input landing__input"
                type="url"
                inputMode="url"
                placeholder="Ссылка Spotify или Яндекс Музыки"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                autoComplete="off"
              />
            </label>
            <div className="landing__cta">
              <button type="submit" className="btn btn--primary">
                Вставить ссылку
              </button>
              <Link className="btn btn--ghost" to="/app/library">
                Открыть библиотеку
              </Link>
            </div>
          </form>
        </div>
      </section>

      <footer className="landing__footer">
        <Link to="/privacy">Конфиденциальность</Link>
        <span>·</span>
        <span>Без скачивания аудио — только YouTube</span>
      </footer>
    </div>
  )
}
