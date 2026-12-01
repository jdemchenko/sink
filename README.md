# Синк

Веб-сервис: ссылка Spotify / Яндекс / плейлист YouTube → match на YouTube → библиотека + плеер. Вход — через Telegram Login.

## Запуск

```bash
cd /home/ubuntu/sink   # или /agent/repos/sink
npm install
npm run dev
```

UI: `http://127.0.0.1:5173` · API: `http://127.0.0.1:8787` (прокси `/api`).

Прод-режим одной командой (статика + API, порт `PORT` или 3000):

```bash
npm run build
npm start
```

На Cursor Apps / Vercel Vite отдаёт `dist` статикой; `/api/*` идёт в Express через `api/index.ts`, SPA deep links — через `vercel.json` rewrites на `index.html`.

На **Netlify**: тот же `dist` + Express в `netlify/functions/api.ts` (`serverless-http`), redirects в `netlify.toml`. Пошагово: `docs/netlify-deploy.md`.

Опционально для реального виджета (нужен домен BotFather на HTTPS):

```bash
export TELEGRAM_BOT_TOKEN=...
export TELEGRAM_BOT_USERNAME=...
npm run dev
```

Секреты не коммить. На Cursor publish — Secrets / `bind-app-secrets`. На Netlify — Environment variables в UI (те же имена). См. `docs/telegram-bot-setup.md` и `docs/netlify-deploy.md`.

## База данных

`cursor-app.json` запрашивает Postgres у Cursor Apps. Локально без `DATABASE_URL` — in-memory PGlite. Миграции: `migrations/*.sql`, в `npm run build` через `scripts/migrate.mjs`.

На Netlify Cursor Apps DB недоступна: задай внешний `DATABASE_URL` (Neon / свой Postgres). Без него serverless API не сохранит юзеров, библиотеку и import jobs между вызовами.

## Скрипты

| Команда | Назначение |
|---|---|
| `npm run dev` | API + UI |
| `npm run build` | Сборка UI + migrate |
| `npm start` | Прод: Express раздаёт `dist` + `/api` |
| `npm run preview` | Только статика Vite (без API) |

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
