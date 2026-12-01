import { Link } from 'react-router-dom'
import { BrandMark } from '../components/BrandMark'
import '../components/ui.css'
import './SimplePages.css'

export function LoginPage() {
  return (
    <div className="simple-page">
      <BrandMark size="nav" to="/" />
      <div className="simple-page__card anim-rise">
        <h1 className="page__title">Вход</h1>
        <p className="page__lead">
          Скоро сюда подключится вход через Telegram — чтобы библиотека жила на сервере и между
          устройствами. Сейчас можно пользоваться Синком без аккаунта.
        </p>
        <div className="simple-page__actions">
          <button type="button" className="btn btn--ink" disabled>
            Войти через Telegram
          </button>
          <p className="section-note">Кнопка появится, когда подключим бота.</p>
          <Link className="btn btn--primary" to="/app/import">
            Продолжить без входа
          </Link>
          <Link className="btn btn--ghost" to="/privacy">
            Политика конфиденциальности
          </Link>
        </div>
      </div>
    </div>
  )
}
