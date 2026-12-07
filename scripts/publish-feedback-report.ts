/**
 * Publish (or overwrite) the sticky Telegram edit-report in forum topic 2.
 *
 * Usage:
 *   npx tsx scripts/publish-feedback-report.ts --text "починили seek"
 *   npx tsx scripts/publish-feedback-report.ts --comment "/report починили seek"
 *   echo 'строка' | npx tsx scripts/publish-feedback-report.ts --stdin
 *
 * Env (names only; bind in Cursor Secrets / Actions secrets — never paste values):
 *   TELEGRAM_FEEDBACK_BOT_TOKEN (or TELEGRAM_BOT_TOKEN fallback)
 *   FEEDBACK_GITHUB_TOKEN (or GITHUB_TOKEN in Actions)
 * Chat/thread defaults are hardcoded in server/feedback/config.ts.
 */
import { getFeedbackConfig } from '../server/feedback/config.ts'
import {
  parseReportCommand,
  publishFeedbackReport,
} from '../server/feedback/report.ts'

function readArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag)
  if (idx < 0) return null
  const next = process.argv[idx + 1]
  return next && !next.startsWith('--') ? next : null
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag)
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main(): Promise<void> {
  // Actions often only have TELEGRAM_BOT_TOKEN / GITHUB_TOKEN.
  if (!process.env.TELEGRAM_FEEDBACK_BOT_TOKEN && process.env.TELEGRAM_BOT_TOKEN) {
    process.env.TELEGRAM_FEEDBACK_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN
  }
  if (!process.env.FEEDBACK_GITHUB_TOKEN && process.env.GITHUB_TOKEN) {
    process.env.FEEDBACK_GITHUB_TOKEN = process.env.GITHUB_TOKEN
  }
  // Script path needs a webhook secret only for getFeedbackConfig().enabled;
  // publishing itself needs bot + github. Synthesize a dummy so enabled=true
  // when the real webhook secret is absent (Actions publish path).
  if (
    !process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET &&
    !process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET_V2
  ) {
    process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET = 'script-local'
  }
  if (!process.env.TELEGRAM_FEEDBACK_ALLOWED_USER_IDS) {
    process.env.TELEGRAM_FEEDBACK_ALLOWED_USER_IDS = '*'
  }

  let text: string | null = readArg('--text')
  const comment = readArg('--comment')
  if (!text && comment) {
    text = parseReportCommand(comment)
    if (text == null) {
      console.error('comment must start with /report')
      process.exit(2)
    }
  }
  if (!text && hasFlag('--stdin')) {
    const raw = (await readStdin()).trim()
    text = parseReportCommand(raw) || raw
  }
  if (!text) {
    console.error(
      'Usage: publish-feedback-report.ts --text "…" | --comment "/report …" | --stdin',
    )
    process.exit(2)
  }

  const cfg = getFeedbackConfig()
  if (!cfg.botToken || !cfg.githubToken || !cfg.chatId) {
    console.error(
      'Missing TELEGRAM_FEEDBACK_BOT_TOKEN (or TELEGRAM_BOT_TOKEN) and/or FEEDBACK_GITHUB_TOKEN (or GITHUB_TOKEN)',
    )
    process.exit(1)
  }

  const result = await publishFeedbackReport(cfg, text)
  if (!result.ok) {
    console.error(JSON.stringify(result))
    process.exit(1)
  }
  console.log(JSON.stringify(result))
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
