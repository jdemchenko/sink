import { timingSafeEqual } from 'node:crypto'
import type { FeedbackConfig } from './config.ts'
import { launchConfigured } from './config.ts'
import {
  acquireLock,
  closeIssue,
  closeIssueNumbers,
  closeIssueWithComment,
  enqueueFeedback,
  listOpenQueue,
  LOCK_STALE_MS,
  readLastMerge,
  readLockState,
  releaseAllLocks,
} from './githubQueue.ts'
import { launchFeedbackAgent } from './launch.ts'
import {
  isAdminUser,
  isAllowedChat,
  isAllowedThread,
  isAllowedUser,
  parseFeedbackMessage,
} from './parse.ts'
import { telegramSendMessage } from './telegramApi.ts'

type FetchLike = typeof fetch

function formatLastMergeLine(
  last: Awaited<ReturnType<typeof readLastMerge>>,
): string {
  if (!last?.prNumber && !last?.prUrl) return 'последний merge: —'
  const pr =
    last.prUrl ||
    (last.prNumber != null ? `PR #${last.prNumber}` : null) ||
    'PR'
  const when = last.mergedAt
    ? ` ${last.mergedAt.replace(/\.\d{3}Z$/, 'Z')}`
    : ''
  const sha = last.mergeSha ? ` (${last.mergeSha.slice(0, 7)})` : ''
  return `последний merge: ${pr}${when}${sha}`
}

export type TelegramUpdate = {
  update_id?: number
  message?: {
    message_id: number
    message_thread_id?: number
    text?: string
    chat?: { id: number; type?: string; is_forum?: boolean }
    from?: { id: number; username?: string; is_bot?: boolean }
  }
}

export type HandleResult = {
  status: number
  body: Record<string, unknown>
}

async function reply(
  cfg: FeedbackConfig,
  chatId: number | string,
  text: string,
  opts: {
    replyTo?: number | string
    messageThreadId?: number | string | null
  },
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: boolean; status?: number; error?: string }> {
  if (!cfg.botToken) return { ok: false, error: 'no-bot-token' }
  try {
    const sent = await telegramSendMessage(
      cfg.botToken,
      {
        chatId,
        text,
        replyToMessageId: opts.replyTo,
        messageThreadId: opts.messageThreadId,
      },
      fetchImpl,
    )
    if (!sent.ok) {
      console.error('[feedback] sendMessage failed', { status: sent.status })
      return { ok: false, status: sent.status, error: 'sendMessage' }
    }
    return { ok: true, status: sent.status }
  } catch (err) {
    console.error('[feedback] sendMessage threw', {
      error: err instanceof Error ? err.message : 'unknown',
    })
    /* best-effort ACK; webhook should still 200 to Telegram */
    return { ok: false, error: 'sendMessage-threw' }
  }
}

/** Process one Telegram update. No LLM. Safe when secrets missing (503). */
export async function handleTelegramFeedbackUpdate(
  cfg: FeedbackConfig,
  update: TelegramUpdate,
  fetchImpl: FetchLike = fetch,
): Promise<HandleResult> {
  if (!cfg.enabled) {
    return {
      status: 503,
      body: {
        ok: false,
        error: 'Telegram feedback bridge is not configured',
      },
    }
  }

  const message = update.message
  if (!message?.text || !message.chat || !message.from) {
    return { status: 200, body: { ok: true, ignored: true } }
  }
  if (message.from.is_bot) {
    return { status: 200, body: { ok: true, ignored: true, reason: 'bot' } }
  }

  const chatId = message.chat.id
  const userId = message.from.id
  const messageId = message.message_id
  const messageThreadId =
    message.message_thread_id != null ? message.message_thread_id : null
  const threadOpts = { replyTo: messageId, messageThreadId }

  if (!isAllowedChat(chatId, cfg.chatId)) {
    return { status: 200, body: { ok: true, ignored: true, reason: 'chat' } }
  }

  if (!isAllowedThread(messageThreadId, cfg.threadId)) {
    return { status: 200, body: { ok: true, ignored: true, reason: 'thread' } }
  }

  const intent = parseFeedbackMessage(message.text, cfg.feedbackPrefix)
  if (intent.kind === 'ignore') {
    return { status: 200, body: { ok: true, ignored: true, reason: 'no-intent' } }
  }

  if (!isAllowedUser(userId, cfg.allowedUserIds)) {
    await reply(cfg, chatId, 'Нет доступа.', threadOpts, fetchImpl)
    return { status: 200, body: { ok: true, denied: true } }
  }

  if (intent.kind === 'enqueue') {
    try {
      const item = await enqueueFeedback(
        cfg,
        {
          text: intent.text,
          telegramUserId: userId,
          telegramUsername: message.from.username || null,
          chatId,
          messageId,
          messageThreadId,
        },
        fetchImpl,
      )
      const ack = await reply(
        cfg,
        chatId,
        `принято (#${item.number})`,
        threadOpts,
        fetchImpl,
      )
      return {
        status: 200,
        body: {
          ok: true,
          queued: true,
          issue: item.number,
          url: item.htmlUrl,
          ackOk: ack.ok,
          ...(ack.ok
            ? {}
            : { ackError: ack.error, ackStatus: ack.status ?? null }),
        },
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : 'queue error'
      console.error('[feedback] enqueue failed', { error })
      const ack = await reply(
        cfg,
        chatId,
        `ошибка очереди: ${error}`,
        threadOpts,
        fetchImpl,
      )
      return {
        status: 200,
        body: {
          ok: false,
          error,
          ackOk: ack.ok,
          ...(ack.ok
            ? {}
            : { ackError: ack.error, ackStatus: ack.status ?? null }),
        },
      }
    }
  }

  if (intent.kind === 'status') {
    try {
      const [queue, lock, last] = await Promise.all([
        listOpenQueue(cfg, fetchImpl),
        readLockState(cfg, fetchImpl),
        readLastMerge(cfg, fetchImpl),
      ])
      const staleMin = Math.round(LOCK_STALE_MS / 60_000)
      const lines = [
        `очередь: ${queue.length}`,
        ...queue.slice(0, 8).map((q) => `• #${q.number} ${q.title}`),
        lock.locked ? 'статус: в работе (lock)' : 'статус: свободно',
        lock.staleReleased && lock.staleReleased.length
          ? `снято устаревших lock: ${lock.staleReleased.map((n) => `#${n}`).join(', ')}`
          : null,
        `lock старше ${staleMin} мин снимается сам; админ: /unlock`,
        formatLastMergeLine(last),
        launchConfigured(cfg) ? 'запуск агента: настроен' : 'запуск агента: не настроен',
      ].filter(Boolean) as string[]
      await reply(cfg, chatId, lines.join('\n'), threadOpts, fetchImpl)
      return {
        status: 200,
        body: {
          ok: true,
          status: true,
          queue: queue.length,
          locked: lock.locked,
          staleReleased: lock.staleReleased || [],
          lastMerge: last
            ? {
                prNumber: last.prNumber,
                prUrl: last.prUrl,
                mergeSha: last.mergeSha,
                mergedAt: last.mergedAt,
              }
            : null,
        },
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : 'status error'
      await reply(cfg, chatId, `ошибка /status: ${error}`, threadOpts, fetchImpl)
      return { status: 200, body: { ok: false, error } }
    }
  }

  // /go, /revert, /unlock, /done — admin only (`*` in ADMIN secret is ignored; numeric ids only)
  if (!isAdminUser(userId, cfg.adminUserIds)) {
    await reply(cfg, chatId, 'Только админ.', threadOpts, fetchImpl)
    return { status: 200, body: { ok: true, denied: true, reason: 'admin' } }
  }

  if (intent.kind === 'done') {
    try {
      const closed: number[] = []
      const failed: string[] = []
      for (const n of intent.issueNumbers) {
        const result = await closeIssueWithComment(
          cfg,
          n,
          `исправлено (админ /done #${n})`,
          fetchImpl,
        )
        if (result.ok) closed.push(n)
        else failed.push(result.error)
      }
      const text =
        closed.length > 0
          ? `снято с очереди: ${closed.map((n) => `#${n}`).join(', ')}`
          : 'ничего не закрыто'
      const extra = failed.length ? `\nошибки: ${failed.join('; ')}` : ''
      await reply(cfg, chatId, `${text}${extra}`, threadOpts, fetchImpl)
      return {
        status: 200,
        body: { ok: failed.length === 0, done: true, closed, failed },
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : 'done error'
      await reply(cfg, chatId, `ошибка /done: ${error}`, threadOpts, fetchImpl)
      return { status: 200, body: { ok: false, error } }
    }
  }

  if (intent.kind === 'unlock') {
    try {
      const locks = await releaseAllLocks(cfg, fetchImpl)
      // One-shot cleanup of agent test / resolved queue leftovers.
      const tests = await closeIssueNumbers(
        cfg,
        [25, 26, 27, 28, 30, 36],
        fetchImpl,
      )
      const closed = [...new Set([...locks.closed, ...tests.closed])]
      const failed = [...locks.failed, ...tests.failed]
      const text =
        closed.length > 0
          ? `lock снят: ${closed.map((n) => `#${n}`).join(', ')}`
          : 'открытых lock не было'
      const extra = failed.length ? `\nошибки: ${failed.join('; ')}` : ''
      await reply(cfg, chatId, `${text}${extra}`, threadOpts, fetchImpl)
      return {
        status: 200,
        body: { ok: failed.length === 0, unlocked: true, closed, failed },
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : 'unlock error'
      await reply(cfg, chatId, `ошибка /unlock: ${error}`, threadOpts, fetchImpl)
      return { status: 200, body: { ok: false, error } }
    }
  }

  if (!launchConfigured(cfg)) {
    await reply(
      cfg,
      chatId,
      cfg.launchTarget === 'inbox'
        ? 'Запуск не настроен (нужен FEEDBACK_GITHUB_TOKEN + inbox PR).'
        : 'Запуск агента не настроен (FEEDBACK_CURSOR_AUTOMATION_URL или FEEDBACK_CLOUD_AGENT_API_KEY).',
      threadOpts,
      fetchImpl,
    )
    return { status: 200, body: { ok: false, error: 'launch not configured' } }
  }

  if (intent.kind === 'go') {
    let heldLock: number | null = null
    try {
      const queue = await listOpenQueue(cfg, fetchImpl)
      if (queue.length === 0) {
        await reply(cfg, chatId, 'Очередь пуста.', threadOpts, fetchImpl)
        return { status: 200, body: { ok: true, empty: true } }
      }
      const queueNumbers = queue.map((q) => q.number)
      const lock = await acquireLock(
        cfg,
        `mode: go\nby: ${userId}\nqueue: ${queueNumbers.join(',')}`,
        fetchImpl,
      )
      if (!lock.ok) {
        await reply(
          cfg,
          chatId,
          'Уже в работе. Подожди ~20 мин или /unlock.',
          threadOpts,
          fetchImpl,
        )
        return { status: 200, body: { ok: false, locked: true } }
      }
      heldLock = lock.issueNumber
      const launched = await launchFeedbackAgent(cfg, 'go', fetchImpl, {
        queueIssueNumbers: queueNumbers,
        lockIssueNumber: lock.issueNumber,
      })
      if (!launched.ok) {
        // Never leave a lock after a failed wake (e.g. inbox PR comment 403).
        await closeIssue(cfg, lock.issueNumber, fetchImpl).catch(() => null)
        heldLock = null
        await reply(cfg, chatId, `ошибка запуска: ${launched.error}`, threadOpts, fetchImpl)
        return { status: 200, body: { ok: false, error: launched.error } }
      }
      heldLock = null
      const ack =
        launched.via === 'inbox'
          ? `передано в чат проекта (${queue.length} в очереди)`
          : `взято в работу (${queue.length} в очереди, via ${launched.via})`
      await reply(cfg, chatId, ack, threadOpts, fetchImpl)
      return {
        status: 200,
        body: {
          ok: true,
          launched: true,
          via: launched.via,
          queue: queue.length,
          lock: lock.issueNumber,
          comment: launched.comment || null,
        },
      }
    } catch (err) {
      if (heldLock != null) {
        await closeIssue(cfg, heldLock, fetchImpl).catch(() => null)
      }
      const error = err instanceof Error ? err.message : 'go error'
      await reply(cfg, chatId, `ошибка /go: ${error}`, threadOpts, fetchImpl)
      return { status: 200, body: { ok: false, error } }
    }
  }

  // revert
  let heldLock: number | null = null
  try {
    const lock = await acquireLock(cfg, `mode: revert\nby: ${userId}`, fetchImpl)
    if (!lock.ok) {
      await reply(
        cfg,
        chatId,
        'Уже в работе. Подожди ~20 мин или /unlock.',
        threadOpts,
        fetchImpl,
      )
      return { status: 200, body: { ok: false, locked: true } }
    }
    heldLock = lock.issueNumber
    const last = await readLastMerge(cfg, fetchImpl)
    if (!last?.mergeSha && !last?.prNumber) {
      await closeIssue(cfg, lock.issueNumber, fetchImpl).catch(() => null)
      heldLock = null
      await reply(cfg, chatId, 'Нет записи о последнем auto-merge.', threadOpts, fetchImpl)
      return { status: 200, body: { ok: false, error: 'no last merge' } }
    }
    const launched = await launchFeedbackAgent(cfg, 'revert', fetchImpl, {
      lockIssueNumber: lock.issueNumber,
    })
    if (!launched.ok) {
      await closeIssue(cfg, lock.issueNumber, fetchImpl).catch(() => null)
      heldLock = null
      await reply(cfg, chatId, `ошибка запуска: ${launched.error}`, threadOpts, fetchImpl)
      return { status: 200, body: { ok: false, error: launched.error } }
    }
    heldLock = null
    const ack =
      launched.via === 'inbox'
        ? `передано в чат проекта (откат)${last.prUrl ? `\n${last.prUrl}` : ''}`
        : `откат запущен (via ${launched.via})${last.prUrl ? `\n${last.prUrl}` : ''}`
    await reply(cfg, chatId, ack, threadOpts, fetchImpl)
    return {
      status: 200,
      body: {
        ok: true,
        launched: true,
        via: launched.via,
        mode: 'revert',
        lock: lock.issueNumber,
        comment: launched.comment || null,
      },
    }
  } catch (err) {
    if (heldLock != null) {
      await closeIssue(cfg, heldLock, fetchImpl).catch(() => null)
    }
    const error = err instanceof Error ? err.message : 'revert error'
    await reply(cfg, chatId, `ошибка /revert: ${error}`, threadOpts, fetchImpl)
    return { status: 200, body: { ok: false, error } }
  }
}

/**
 * Require a configured webhook secret and a matching header (constant-time).
 * Missing expected secret → false (caller should respond 503).
 */
export function verifyWebhookSecret(
  headerValue: string | undefined | null,
  expected: string | null,
): boolean {
  if (!expected || !headerValue) return false
  const a = Buffer.from(headerValue)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
