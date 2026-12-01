# Синк

Веб-оболочка переноса музыки: ссылка Spotify / Яндекс → плейлист на YouTube.

Фаза A — каркас UI (роуты, герой, импорт/библиотека, плеер). Без реального импорта и Telegram.

## Запуск

```bash
cd /home/ubuntu/sink   # или /agent/repos/sink
npm install
npm run dev
```

Открой URL из терминала (обычно `http://localhost:5173`).

## Скрипты

| Команда | Назначение |
|---|---|
| `npm run dev` | Dev-сервер Vite |
| `npm run build` | Production-сборка |
| `npm run preview` | Превью сборки |

## Маршруты

- `/` — лендинг-герой
- `/app` → `/app/import`
- `/app/import` — форма импорта
- `/app/library` — плейлисты
- `/app/library/:id` — треки
- `/app/queue` — очередь
- `/login` — заглушка Telegram
- `/privacy` — черновик политики
