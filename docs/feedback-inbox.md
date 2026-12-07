# Feedback inbox

Long-lived draft PR used as a wake channel for the Project coordinator.

On Telegram `/go`, the Sink feedback bridge posts a PR comment:

```
/go queue=<issue>,… lock=#<lockIssue>
```

Do **not** merge this PR. The coordinator watches comments and launches workers.
