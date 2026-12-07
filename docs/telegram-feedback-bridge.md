# Telegram feedback → code bridge

Queue Telegram `#правка` messages as GitHub issues (`sink-feedback`) with **no LLM**.  
`/go` from a whitelisted admin launches **one** Cursor Automation (or Cloud Agents API fallback).

Russian design + Ivan setup steps: see the Project doc `telegram-feedback-bridge-ru.md` in the Sink agent store.

## Endpoint

- `POST /api/telegram/feedback` — Telegram webhook
- `POST /api/telegram/feedback/report` — sticky edit-report into forum topic (`{ "text" }` or `{ "comment": "/report …" }`; auth = webhook secret via `X-Feedback-Report-Secret` / `X-Telegram-Bot-Api-Secret-Token` / `Authorization: Bearer`)
- `GET /api/telegram/feedback/health` — configured? (no secrets leaked)

### Coordinator edit reports (no bot token on the agent)

1. Comment on draft inbox PR `#32`:

```
/report
короткий отчёт о правках, лёгкий тон
```

   Or dispatch without a PR comment:

```bash
gh workflow run feedback-edit-report.yml -f text='короткий отчёт о правках, лёгкий тон'
```

2. Workflow `.github/workflows/feedback-edit-report.yml` publishes to topic `2`, preferring `editMessageText` on the sticky status message. `message_id` is stored on meta-issue `sink-feedback-status` (same pattern as the lock).

3. Ivan one-time: add Actions secret `TELEGRAM_FEEDBACK_BOT_TOKEN` (or reuse `TELEGRAM_BOT_TOKEN` if that bot is in the group). Never paste token values in chat. Optional: `FEEDBACK_GITHUB_TOKEN` for the status issue; otherwise the workflow uses `GITHUB_TOKEN`.

Header when a webhook secret is set:  
`X-Telegram-Bot-Api-Secret-Token: <secret>`

## Env (names only — bind via Cursor Secrets / host UI)

| Name | Required for |
|---|---|
| `TELEGRAM_FEEDBACK_BOT_TOKEN` | queue + replies |
| `TELEGRAM_FEEDBACK_ALLOWED_USER_IDS` | `#правка` / `/status` — comma ids, or `*` = any non-bot member of the allowed chat/topic |
| `TELEGRAM_FEEDBACK_ADMIN_USER_IDS` | `/go` `/revert` only (required when allowed is `*`) |
| `TELEGRAM_FEEDBACK_WEBHOOK_SECRET_V2` | **preferred** webhook auth (`X-Telegram-Bot-Api-Secret-Token`); missing → fall back to `TELEGRAM_FEEDBACK_WEBHOOK_SECRET`; both missing → POST 503 |
| `TELEGRAM_FEEDBACK_WEBHOOK_SECRET` | fallback webhook auth if V2 unset |
| `FEEDBACK_GITHUB_TOKEN` | fine-grained PAT: **Issues** + **Pull requests** Read and write (queue/lock issues + wake/report comment checks) |
| `FEEDBACK_LAUNCH_TARGET` | `inbox` (default) or `automation` |
| `FEEDBACK_INBOX_PR` | draft wake PR number (default `32`) |
| `FEEDBACK_CURSOR_AUTOMATION_URL` | `/go` when `FEEDBACK_LAUNCH_TARGET=automation` |
| `FEEDBACK_CURSOR_AUTOMATION_AUTH` | Automation `Authorization` |
| `FEEDBACK_CLOUD_AGENT_API_KEY` | automation fallback (not `CURSOR_*`) |

Inbox mode posts a PR comment `/go queue=<n>,… lock=#<lock>` on the draft feedback-inbox PR so the Project coordinator can wake. If wake fails (e.g. missing Pull requests write → HTTP 403), the bridge closes the lock immediately so `/go` does not stick.

Chat/thread are **not** secrets: defaults `-1005674518406` / topic `2`. Optional overrides: `TELEGRAM_FEEDBACK_CHAT_ID_V2`, `TELEGRAM_FEEDBACK_THREAD_ID_V2` (legacy `TELEGRAM_FEEDBACK_CHAT_ID` / `TELEGRAM_FEEDBACK_THREAD_ID` are ignored). Other optional: `FEEDBACK_GITHUB_REPO`, `FEEDBACK_PREFIX` (default `#правка`), `FEEDBACK_QUEUE_LABEL`.

Forum groups: every bot reply includes the incoming `message_thread_id` so acks stay in the topic, not General. Queue issues store `telegram_message_thread_id` for the agent.

Admin `/unlock` closes open `sink-feedback-lock` issues. Locks older than ~20 minutes are closed automatically on `/status` / `/go` (via `FEEDBACK_GITHUB_TOKEN`).
Admin `/done 37 38` closes those queue issues with a short comment.
On PR merge to `main`, Action `feedback-pr-merged` closes issues referenced via `Fixes`/`Closes`/`(#N)` and upserts `sink-feedback-last-merge` so `/status` shows the real last PR.

Login keeps using `TELEGRAM_BOT_TOKEN` / `TELEGRAM_BOT_USERNAME` — separate bot recommended for feedback.

## Hosting

Works on current Cursor Apps host (`/api/*` → Express). Netlify PR #13 is optional; after a host move, only `setWebhook` URL host changes.

## Agent prompt

Paste `docs/telegram-feedback-agent-prompt.md` into the Cursor Automation prompt field.

