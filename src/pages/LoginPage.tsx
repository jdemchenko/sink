import { Link } from 'react-router-dom'
import { BrandMark } from '../components/BrandMark'
import { TelegramLoginButton } from '../components/TelegramLoginButton'
import { useApp } from '../lib/AppContext'
import { useAuth } from '../lib/AuthContext'
import '../components/ui.css'
import './SimplePages.css'

export function LoginPage() {
  const { library } = useApp()
  const {
    ready,
    configured,
    botUsername,
    configMessage,
    user,
    mergeOffer,
    authError,
    loginFromTelegram,
    logout,
    acceptMerge,
    declineMerge,
  } = useAuth()

  const guestCount = library.playlists.length

  return (
    <div className="simple-page">
      <BrandMark size="nav" to="/" />

      {!ready ? (
        <p className="section-note">Проверяем вход…</p>
      ) : user ? (
        <div className="simple-page__card anim-rise">
          <h1 className="page__title">Профиль</h1>
          <div className="profile-card">
            {user.photoUrl ? (
              <img className="profile-card__avatar" src={user.photoUrl} alt="" width={72} height={72} />
            ) : (
              <div className="profile-card__avatar profile-card__avatar--fallback" aria-hidden="true">
                {user.firstName.slice(0, 1)}
              </div>
            )}
            <div className="profile-card__meta">
              <strong>{user.displayName}</strong>
              {user.username && <span className="section-note">@{user.username}</span>}
              <span className="section-note">Telegram · библиотека на сервере</span>
            </div>
          </div>

          {mergeOffer && (
            <div className="merge-banner" role="dialog" aria-label="Перенос библиотеки">
              <p>
                В этом браузере есть локальная библиотека
                {guestCount ? ` (${guestCount} плейлист${guestCount === 1 ? '' : guestCount < 5 ? 'а' : 'ов'})` : ''}.
                Перенести её в аккаунт Telegram?
              </p>
              <div className="merge-banner__actions">
                <button type="button" className="btn btn--primary" onClick={() => void acceptMerge()}>
                  Перенести
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => void declineMerge()}>
                  Не сейчас
                </button>
              </div>
            </div>
          )}

          <div className="simple-page__actions">
            <Link className="btn btn--primary" to="/app/library">
              Открыть библиотеку
            </Link>
            <button type="button" className="btn btn--ghost" onClick={() => void logout()}>
              Выйти
            </button>
          </div>
        </div>
      ) : (
        <div className="simple-page__card anim-rise">
          <h1 className="page__title">Профиль</h1>
          <p className="page__lead">
            Войди через Telegram — библиотека сохранится на сервере и откроется с другого устройства.
            Без входа всё остаётся только в этом браузере.
          </p>

          {!configured && (
            <div className="auth-banner" role="status">
              <strong>Telegram не настроен</strong>
              <p>
                {configMessage ||
                  'На сервере нет TELEGRAM_BOT_TOKEN / TELEGRAM_BOT_USERNAME. Виджет входа появится после привязки секретов.'}
              </p>
            </div>
          )}

          <div className="simple-page__actions">
            {configured && botUsername ? (
              <TelegramLoginButton
                botUsername={botUsername}
                onAuth={(payload) => {
                  void loginFromTelegram(payload).catch((err) => {
                    console.error(err)
                  })
                }}
              />
            ) : (
              <button type="button" className="btn btn--ink" disabled>
                Войти через Telegram
              </button>
            )}

            {authError && (
              <p className="import-form__error" role="alert">
                {authError}
              </p>
            )}

            <Link className="btn btn--primary" to="/app/import">
              Продолжить без входа
            </Link>
            <Link className="btn btn--ghost" to="/privacy">
              Политика конфиденциальности
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}
