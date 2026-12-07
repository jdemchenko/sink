# Feedback inbox

Long-lived draft PR used as a wake channel for the Project coordinator.

On Telegram `/go`, the Sink feedback bridge posts a PR comment:

```
/go queue=<issue>,… lock=#<lockIssue>
```

Do **not** merge this PR. The coordinator watches comments and launches workers.

## Edit reports → Telegram topic

After fixes land, the Project coordinator (or a worker with repo write) posts a PR comment:

```
/report
Починили sticky pause на Lock Screen — больше не оживает сам.
Now Playing переживает блокировку экрана.
```

Single-line form also works:

```
/report починили seek; shuffle не ломается
```

GitHub Action `feedback-edit-report` picks that up (OWNER/MEMBER/COLLABORATOR only), then:

1. Tries `editMessageText` on the sticky status message in forum topic `2`
2. If that fails (or there is no stored `message_id`), sends a new message and stores its id on issue `sink-feedback-status`

No bot token on the coordinator — the Action uses repo Actions secrets.

If commenting on the PR is awkward, dispatch the same workflow:

```bash
gh workflow run feedback-edit-report.yml -f text='починили seek'
```

Manual/script path (secrets already in env):

```bash
npm run report:feedback -- --text "починили seek"
```

Bridge path (preferred for agents without a bot token):

```http
POST https://sink.apps.grok.bot/api/telegram/feedback/report
Authorization: Bearer <TELEGRAM_FEEDBACK_WEBHOOK_SECRET_V2>
Content-Type: application/json

{"text":"починили seek"}
```

Or pass a trusted inbox PR comment id (OWNER/MEMBER/COLLABORATOR `/report` only; uses `FEEDBACK_GITHUB_TOKEN`, no webhook secret):

```http
POST https://sink.apps.grok.bot/api/telegram/feedback/report
Content-Type: application/json

{"commentId": 1234567890}
```
