import { Link } from 'react-router-dom'
import { BrandMark } from '../components/BrandMark'
import '../components/ui.css'
import './SimplePages.css'

export function PrivacyPage() {
  return (
    <div className="simple-page">
      <BrandMark size="nav" to="/" />
      <article className="simple-page__card anim-rise">
        <h1 className="page__title">Конфиденциальность</h1>
        <div className="privacy-body">
          <p>
            <strong>Синк</strong> помогает переносить публичные ссылки на музыку в плейлисты для
            прослушивания через YouTube. Мы не скачиваем аудиофайлы и не обходим защиту сервисов.
          </p>
          <p>
            Без входа данные библиотеки хранятся только в твоём браузере (localStorage). После
            подключения входа через Telegram мы будем хранить на сервере идентификатор Telegram,
            имя и твои плейлисты — чтобы открывать их с другого устройства.
          </p>
          <p>
            Этот текст — черновик для оболочки. Полная политика появится до публичного запуска
            входа через Telegram.
          </p>
        </div>
        <Link className="btn btn--ghost" to="/">
          На главную
        </Link>
      </article>
    </div>
  )
}
