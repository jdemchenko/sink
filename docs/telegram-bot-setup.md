# Настройка Telegram Login для Синк

Секреты **не вставляй в чат** и не коммить в репозиторий. На публикации привяжи их через Cursor Secrets / `bind-app-secrets`.

## Переменные окружения

| Имя | Назначение |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Токен бота от BotFather |
| `TELEGRAM_BOT_USERNAME` | Username бота без `@` (для Login Widget). По умолчанию в коде: `SinkMusicTgBot` |
| `SESSION_SECRET` | **Обязателен в production** для подписи cookie. Без него вход через Telegram отключён. Не выводится из токена бота. Локально без него — только dev-fallback |

Без токена и username API отвечает `configured: false`. UI **не** показывает баннер про отсутствие секретов — тихий гостевой режим (импорт и библиотека в браузере). Виджет Login появляется только когда секреты реально доступны runtime.

## Шаги для Ивана (BotFather)

1. Открой [@BotFather](https://t.me/BotFather) в Telegram.
2. `/newbot` — создай бота продукта (отдельно от ops `@botmyspace_bot`).
3. Сохрани токен → это `TELEGRAM_BOT_TOKEN`.
4. Username бота → `TELEGRAM_BOT_USERNAME`.
5. `/setdomain` у BotFather для этого бота — укажи **только хост** публичного HTTPS-домена Синка, без `https://` и без пути: `sink.apps.grok.bot`.
6. На домене должна открываться страница `/privacy` (уже есть в приложении).
7. В Cursor: Secrets → добавь `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` и `SESSION_SECRET` → агент вызовет `bind-app-secrets`.
8. Visibility приложения в publish dialog: **Public** — иначе друг увидит gate «sign in required», а не Синк.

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
