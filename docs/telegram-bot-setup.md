# Настройка Telegram Login для Синк

Секреты **не вставляй в чат** и не коммить в репозиторий. На Cursor publish — Secrets / `bind-app-secrets`. На Netlify — Site → Environment variables (см. `docs/netlify-deploy.md`).

## Переменные окружения

| Имя | Назначение |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Токен бота от BotFather |
| `TELEGRAM_BOT_USERNAME` | Username бота без `@` (для Login Widget). По умолчанию в коде: `SinkMusicTgBot` |
| `SESSION_SECRET` | **Обязателен в production** для подписи cookie. Без него вход через Telegram отключён. Не выводится из токена бота. Локально без него — только dev-fallback |
| `DATABASE_URL` | Postgres. На Netlify обязателен (внешний Neon/свой DB); Cursor Apps DB с Netlify не работает |

Без токена и username API отвечает `configured: false`. UI **не** показывает баннер про отсутствие секретов — тихий гостевой режим (импорт и библиотека в браузере). Виджет Login появляется только когда секреты реально доступны runtime.

## Шаги для Ивана (BotFather)

1. Открой [@BotFather](https://t.me/BotFather) в Telegram.
2. `/newbot` — создай бота продукта (отдельно от ops `@botmyspace_bot`).
3. Сохрани токен → это `TELEGRAM_BOT_TOKEN`.
4. Username бота → `TELEGRAM_BOT_USERNAME`.
5. `/setdomain` у BotFather для этого бота — укажи **только хост** публичного HTTPS-домена Синка, без `https://` и без пути. Для Cursor Apps: `sink.apps.grok.bot`. Для Netlify: хост вида `your-site.netlify.app` (после первого деплоя).
6. На домене должна открываться страница `/privacy` (уже есть в приложении).
7. Секреты: Cursor Secrets (`bind-app-secrets`) и/или Netlify Environment variables — те же имена. На Netlify дополнительно `DATABASE_URL`.
8. Visibility Cursor Apps: **Public**, если остаёшься на `apps.grok.bot`. На Netlify сайт публичный по умолчанию.

## Локальная проверка

```bash
export TELEGRAM_BOT_TOKEN=...
export TELEGRAM_BOT_USERNAME=...
cd /home/ubuntu/sink
npm run dev
```

Login Widget на `http://127.0.0.1:5173/login` Telegram часто **не принимает** без публичного домена из `/setdomain`. Проверка HMAC и cookie возможна через API с валидным payload; e2e виджета — на HTTPS-домене после publish.

## Проверка подписи (сервер)

По [документации Telegram Login](https://core.telegram.org/widgets/login#checking-authorization):

1. Собрать `key=value` по всем полям кроме `hash`, отсортировать, соединить `\n`.
2. `secret_key = SHA256(bot_token)`.
3. `HMAC_SHA256(data_check_string, secret_key)` сравнить с `hash`.
4. Отклонить устаревший `auth_date` (по умолчанию старше 24 часов).
