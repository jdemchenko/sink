import type { FeedbackConfig } from './config.ts'
import {
  readStatusMessage,
  writeStatusMessage,
} from './githubQueue.ts'
import {
  telegramEditMessageText,
  telegramSendMessage,
} from './telegramApi.ts'

type FetchLike = typeof fetch

export type PublishReportResult =
  | {
      ok: true
      mode: 'edited' | 'sent'
      messageId: number
      statusIssue: number | null
      text: string
    }
  | { ok: false; error: string }

const REPORT_COMMAND_RE = /^\/report(?:@\w+)?(?:\s+([\s\S]*))?$/i

/**
 * Extract report body from an inbox PR comment or Telegram-style command.
 * Returns null when the text is not a /report command.
 */
export function parseReportCommand(text: string): string | null {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim()
  if (!raw) return null
  const m = raw.match(REPORT_COMMAND_RE)
  if (!m) return null
  const body = (m[1] || '').trim()
  return body || null
}

/** Sticky status text posted/edited in the forum topic. */
export function formatEditReportMessage(reportText: string): string {
  const body = String(reportText || '').replace(/\r\n/g, '\n').trim()
  const when = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  return [`Правки (обновлено ${when})`, '', body].join('\n')
}

/**
 * Publish a short edit report into the feedback forum topic.
 * Prefers editMessageText on the sticky status message; otherwise sendMessage
 * and persist the new message_id on the sink-feedback-status issue.
 */
export async function publishFeedbackReport(
  cfg: FeedbackConfig,
  reportText: string,
  fetchImpl: FetchLike = fetch,
): Promise<PublishReportResult> {
  const body = String(reportText || '').replace(/\r\n/g, '\n').trim()
  if (!body) return { ok: false, error: 'empty report' }
  if (!cfg.botToken) return { ok: false, error: 'bot token missing' }
  if (!cfg.chatId) return { ok: false, error: 'chat id missing' }
  if (!cfg.githubToken) return { ok: false, error: 'FEEDBACK_GITHUB_TOKEN missing' }

  const text = formatEditReportMessage(body)
  const threadId = cfg.threadId
  const existing = await readStatusMessage(cfg, fetchImpl)
  const existingId = existing?.messageId ?? null

  if (existingId != null) {
    const edited = await telegramEditMessageText(
      cfg.botToken,
      { chatId: cfg.chatId, messageId: existingId, text },
      fetchImpl,
    )
    if (edited.ok) {
      const saved = await writeStatusMessage(
        cfg,
        {
          messageId: existingId,
          chatId: cfg.chatId,
          threadId,
          text: body,
        },
        fetchImpl,
      )
      return {
        ok: true,
        mode: 'edited',
        messageId: existingId,
        statusIssue: saved.ok ? saved.issueNumber : existing.issueNumber,
        text,
      }
    }
  }

  const sent = await telegramSendMessage(
    cfg.botToken,
    {
      chatId: cfg.chatId,
      text,
      messageThreadId: threadId,
    },
    fetchImpl,
  )
  if (!sent.ok || sent.messageId == null) {
    return {
      ok: false,
      error:
        sent.description ||
        `sendMessage failed HTTP ${sent.status}` ||
        'sendMessage failed',
    }
  }

  const saved = await writeStatusMessage(
    cfg,
    {
      messageId: sent.messageId,
      chatId: cfg.chatId,
      threadId,
      text: body,
    },
    fetchImpl,
  )
  if (!saved.ok) {
    return {
      ok: false,
      error: `telegram ok (message ${sent.messageId}) but status issue failed: ${saved.error}`,
    }
  }

  return {
    ok: true,
    mode: 'sent',
    messageId: sent.messageId,
    statusIssue: saved.issueNumber,
    text,
  }
}
