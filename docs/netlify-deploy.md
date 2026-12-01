# Деплой Синка на Netlify

Цель: тот же SPA + Express API, что на Cursor Apps / Vercel, но на публичном Netlify-домене (без VPN к `apps.grok.bot`).

## Что уже в репозитории

| Файл | Назначение |
|---|---|
| `netlify.toml` | build → `dist`, Functions, rewrite `/api/*`, SPA fallback |
| `netlify/functions/api.ts` | Express (`server/app.ts`) через `serverless-http` |
| `vercel.json` / `api/index.ts` | прежний Vercel/Cursor путь — не ломаем |

Локально API по-прежнему: `npm run dev` / `npm start`. Netlify только для прод-хостинга.

## Переменные окружения (Netlify UI → Site configuration → Environment variables)

Секреты **не вставляй в чат** и не коммить. Скопируй значения из Cursor Secrets / своего менеджера паролей в Netlify UI (scopes: **Builds** + **Functions**).

| Имя | Обязательно | Назначение |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | да (для входа) | токен BotFather |
| `TELEGRAM_BOT_USERNAME` | да (для виджета) | без `@`, например `SinkMusicTgBot` |
| `SESSION_SECRET` | да в production | подпись cookie; без него Telegram-сессии отключены |
| `DATABASE_URL` | **да на Netlify** | Postgres (см. ниже). Cursor Apps DB с Netlify **не** достучится |
| `DATABASE_URL_UNPOOLED` | рекомендуется | для `scripts/migrate.mjs` на build (Neon: connection string без пула) |

Опционально: `TELEGRAM_AUTH_MAX_AGE_SEC` (по умолчанию 86400).

После первого деплоя: BotFather → `/setdomain` → **только хост** Netlify-сайта (например `sink-xxxx.netlify.app`), без `https://`. Страница `/privacy` уже есть.

## Postgres

На serverless каждый вызов Function — отдельный isolate. In-memory **PGlite** (локальный fallback без `DATABASE_URL`) **не** подходит для продакшена на Netlify: библиотека, юзеры и import jobs пропадут между запросами.

**Нужен внешний Postgres**, куда Netlify сможет ходить по `DATABASE_URL`:

1. Бесплатный [Neon](https://neon.tech) / Supabase / любой Postgres, который уже есть у Ивана.
2. В Netlify UI задать `DATABASE_URL` (и лучше `DATABASE_URL_UNPOOLED` для миграций).
3. Build (`npm run build`) применит `migrations/*.sql` через `scripts/migrate.mjs`, если URL задан на build.
4. Учётки Cursor Cloud Apps / `cursor-app.json` для Netlify **не** используются — это другой хостинг.

Мы **не** создаём и не выдумываем credentials: строку подключения Иван вставляет только в Netlify UI.

Без `DATABASE_URL` сайт может открыться, но импорт (progressive jobs) и серверная библиотека после Telegram Login будут нестабильны или пустые.

## Подключить репозиторий (если CLI не залогинен)

Агент в этой среде **не** залогинен в Netlify (`NETLIFY_AUTH_TOKEN` нет) — создать сайт и получить live URL может только Иван:

1. Открой [app.netlify.com](https://app.netlify.com) → **Add new site** → **Import an existing project** → GitHub → `jdemchenko/sink`.
2. Branch: `main` (после merge PR) или ветка PR для превью.
3. Build settings подтянутся из `netlify.toml` (`npm run build`, publish `dist`). Не меняй publish directory на корень.
4. **Environment variables** — добавь таблицу выше **до** первого успешного деплоя с auth/DB.
5. Deploy site → дождись green build.
6. Live URL вида `https://<site-name>.netlify.app` — пришли в чат проекта; обнови BotFather `/setdomain`.
7. (Опционально) Site settings → Domain management → свой домен.

### CLI (если аккаунт уже связан локально)

```bash
cd /path/to/sink
npx netlify-cli login
npx netlify-cli init          # link repo / create site
npx netlify-cli env:set TELEGRAM_BOT_USERNAME SinkMusicTgBot
# токены и SESSION_SECRET / DATABASE_URL — только через UI или env:set у себя, не в чат
npx netlify-cli deploy --build --prod
```

## Проверка после деплоя

1. `GET https://<site>/api/health` → `ok: true`, при секретах `telegramConfigured: true`, `sessionReady: true`.
2. Открыть `/`, `/login`, deep link `/app/library` (SPA fallback).
3. Импорт короткого трека/плейлиста (guest) при живом `DATABASE_URL`.
4. Telegram Login на HTTPS-домене из `/setdomain`.

## Ограничения Netlify Functions

- Таймаут ~10 с (free) / до 26 с (Pro). Импорт уже progressive (`/step`) — укладывается в лимит.
- In-memory rate limit не общий между isolates (как на Vercel Fluid) — защита best-effort.
- Плеер YouTube IFrame без изменений; «Open on YouTube» не используем как product-fix.
