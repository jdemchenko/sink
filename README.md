# Синк

Веб-сервис: ссылка Spotify / Яндекс / плейлист YouTube → match на YouTube → библиотека + плеер. Вход — через Telegram Login.

## Запуск

```bash
cd /home/ubuntu/sink   # или /agent/repos/sink
npm install
npm run dev
```

UI: `http://127.0.0.1:5173` · API: `http://127.0.0.1:8787` (прокси `/api`).

Опционально для реального виджета (нужен домен BotFather на HTTPS):

```bash
export TELEGRAM_BOT_TOKEN=...
export TELEGRAM_BOT_USERNAME=...
npm run dev
```

Секреты не коммить. На publish — Cursor Secrets / `bind-app-secrets`. См. `docs/telegram-bot-setup.md`.

## Скрипты

| Команда | Назначение |
|---|---|
| `npm run dev` | API + UI |
| `npm run build` | Сборка UI |
| `npm run preview` | Превью UI |

## Маршруты UI

- `/` — лендинг
- `/app/import` — импорт
- `/app/library`, `/app/library/:id` — библиотека
- `/app/queue` — очередь
- `/login` — Telegram Login / профиль
- `/privacy` — политика (нужна для Login domain)

## API (auth)

- `GET /api/auth/config` — настроен ли бот
- `POST /api/auth/telegram` — проверка Login Widget + httpOnly cookie
- `GET /api/auth/me` · `POST /api/auth/logout`
- `GET|PUT /api/library/server` · `POST /api/library/merge`
