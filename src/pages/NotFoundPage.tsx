import { Link } from 'react-router-dom'
import { BrandMark } from '../components/BrandMark'
import '../components/ui.css'
import './SimplePages.css'

export function NotFoundPage() {
  return (
    <div className="simple-page">
      <BrandMark size="nav" to="/" />
      <div className="simple-page__card anim-rise">
        <p className="section-note">Ошибка 404</p>
        <h1 className="page__title">Страница не найдена</h1>
        <p className="page__lead">
          Такой страницы в Синке нет. Возможно, ссылка устарела или в адресе опечатка.
        </p>
        <div className="simple-page__actions">
          <Link className="btn btn--primary" to="/">
            На главную
          </Link>
          <Link className="btn btn--ghost" to="/app/import">
            К импорту
          </Link>
          <Link className="btn btn--ghost" to="/app/library">
            В библиотеку
          </Link>
        </div>
      </div>
    </div>
  )
}
