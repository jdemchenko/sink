import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

const TITLES: Array<{ test: (path: string) => boolean; title: string }> = [
  { test: (p) => p === '/', title: 'Синк — музыка по ссылке' },
  { test: (p) => p.startsWith('/app/import'), title: 'Импорт — Синк' },
  { test: (p) => p.startsWith('/app/library'), title: 'Библиотека — Синк' },
  { test: (p) => p.startsWith('/app/queue'), title: 'Очередь — Синк' },
  { test: (p) => p.startsWith('/login'), title: 'Профиль — Синк' },
  { test: (p) => p.startsWith('/privacy'), title: 'Конфиденциальность — Синк' },
]

export function DocumentTitle() {
  const { pathname } = useLocation()
  useEffect(() => {
    const hit = TITLES.find((t) => t.test(pathname))
    document.title = hit?.title || 'Страница не найдена — Синк'
  }, [pathname])
  return null
}
