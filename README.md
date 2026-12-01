# Синк

Веб-сервис: ссылка Spotify / Яндекс / плейлист YouTube → match на YouTube → библиотека + плеер.

## Запуск

```bash
cd /home/ubuntu/sink   # или /agent/repos/sink
npm install
npm run dev
```

Откроется UI на `http://127.0.0.1:5173`, API на `http://127.0.0.1:8787` (прокси `/api` через Vite).

Отдельно:

```bash
npm run dev:api   # Express API
npm run dev:web   # Vite UI
```

## Скрипты

| Команда | Назначение |
|---|---|
| `npm run dev` | API + UI вместе |
| `npm run build` | Production-сборка UI |
| `npm run preview` | Превью UI-сборки |

## Маршруты UI

- `/` — лендинг
- `/app/import` — импорт по ссылке + прогресс
- `/app/library`, `/app/library/:id` — библиотека
- `/app/queue` — очередь
- `/login`, `/privacy` — заглушки (Telegram — фаза C)

## API

- `GET /api/health`
- `POST /api/import/validate` `{ url }`
- `POST /api/import/url` `{ url, playlistName? }` → job
- `GET /api/import/jobs/:id`

Гостевая библиотека — в `localStorage`. Telegram и publish — следующие фазы.
