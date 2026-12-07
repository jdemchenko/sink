import type { FeedbackConfig } from './config.ts'

export type QueueItem = {
  number: number
  title: string
  body: string
  htmlUrl: string
  state: 'open' | 'closed'
}

export type LastMergeRecord = {
  prNumber: number | null
  prUrl: string | null
  mergeSha: string | null
  mergedAt: string | null
  raw: string
}

type FetchLike = typeof fetch

function apiBase(repo: string): string {
  return `https://api.github.com/repos/${repo}`
}

function headers(token: string): HeadersInit {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'sink-feedback-bridge',
  }
}

async function ensureLabel(
  cfg: FeedbackConfig,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  if (!cfg.githubToken) return
  const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/labels/${encodeURIComponent(cfg.queueLabel)}`, {
    headers: headers(cfg.githubToken),
  })
  if (res.status === 200) return
  if (res.status !== 404) {
    throw new Error(`GitHub label check failed: HTTP ${res.status}`)
  }
  const create = await fetchImpl(`${apiBase(cfg.githubRepo)}/labels`, {
    method: 'POST',
    headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: cfg.queueLabel,
      color: '0E8A16',
      description: 'Telegram feedback queue (no LLM until /go)',
    }),
  })
  if (!create.ok && create.status !== 422) {
    throw new Error(`GitHub label create failed: HTTP ${create.status}`)
  }
}

export function buildIssueBody(input: {
  text: string
  telegramUserId: number | string
  telegramUsername?: string | null
  chatId: number | string
  messageId: number | string
  /** Forum topic id (message_thread_id); empty if not a forum topic message. */
  messageThreadId?: number | string | null
}): string {
  const thread =
    input.messageThreadId != null && input.messageThreadId !== ''
      ? String(input.messageThreadId)
      : ''
  const lines = [
    '<!-- sink-feedback-queue -->',
    '',
    input.text.trim(),
    '',
    '---',
    '',
    `telegram_user_id: ${input.telegramUserId}`,
    `telegram_username: ${input.telegramUsername || ''}`,
    `telegram_chat_id: ${input.chatId}`,
    `telegram_message_id: ${input.messageId}`,
    `telegram_message_thread_id: ${thread}`,
    `queued_at: ${new Date().toISOString()}`,
  ]
  return lines.join('\n')
}

export function buildIssueTitle(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  const clipped = oneLine.length > 72 ? `${oneLine.slice(0, 69)}…` : oneLine
  return `feedback: ${clipped}`
}

export async function enqueueFeedback(
  cfg: FeedbackConfig,
  input: {
    text: string
    telegramUserId: number | string
    telegramUsername?: string | null
    chatId: number | string
    messageId: number | string
    messageThreadId?: number | string | null
  },
  fetchImpl: FetchLike = fetch,
): Promise<QueueItem> {
  if (!cfg.githubToken) throw new Error('FEEDBACK_GITHUB_TOKEN missing')
  await ensureLabel(cfg, fetchImpl)
  const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/issues`, {
    method: 'POST',
    headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: buildIssueTitle(input.text),
      body: buildIssueBody(input),
      labels: [cfg.queueLabel],
    }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`GitHub create issue failed: HTTP ${res.status} ${detail.slice(0, 200)}`)
  }
  const data = (await res.json()) as {
    number: number
    title: string
    body: string
    html_url: string
    state: string
  }
  return {
    number: data.number,
    title: data.title,
    body: data.body || '',
    htmlUrl: data.html_url,
    state: data.state === 'closed' ? 'closed' : 'open',
  }
}

export async function listOpenQueue(
  cfg: FeedbackConfig,
  fetchImpl: FetchLike = fetch,
): Promise<QueueItem[]> {
  if (!cfg.githubToken) throw new Error('FEEDBACK_GITHUB_TOKEN missing')
  const url = new URL(`${apiBase(cfg.githubRepo)}/issues`)
  url.searchParams.set('state', 'open')
  url.searchParams.set('labels', cfg.queueLabel)
  url.searchParams.set('per_page', '50')
  const res = await fetchImpl(url, { headers: headers(cfg.githubToken) })
  if (!res.ok) throw new Error(`GitHub list issues failed: HTTP ${res.status}`)
  const data = (await res.json()) as Array<{
    number: number
    title: string
    body: string
    html_url: string
    state: string
    pull_request?: unknown
  }>
  return data
    .filter((i) => !i.pull_request)
    .filter(
      (i) =>
        i.title !== cfg.lockIssueTitle &&
        i.title !== cfg.lastMergeIssueTitle &&
        i.title !== cfg.statusIssueTitle,
    )
    .map((i) => ({
      number: i.number,
      title: i.title,
      body: i.body || '',
      htmlUrl: i.html_url,
      state: i.state === 'closed' ? 'closed' : 'open',
    }))
}

async function findIssueByTitle(
  cfg: FeedbackConfig,
  title: string,
  fetchImpl: FetchLike,
): Promise<{ number: number; body: string; state: string; html_url: string } | null> {
  if (!cfg.githubToken) return null
  const url = new URL(`${apiBase(cfg.githubRepo)}/issues`)
  url.searchParams.set('state', 'all')
  url.searchParams.set('per_page', '30')
  // Search via list + filter — avoids depending on Search API scope.
  const res = await fetchImpl(url, { headers: headers(cfg.githubToken) })
  if (!res.ok) return null
  const data = (await res.json()) as Array<{
    number: number
    title: string
    body: string
    state: string
    html_url: string
    pull_request?: unknown
  }>
  const issues = data.filter((i) => !i.pull_request && i.title === title)
  // Prefer an open issue so a closed lock cannot hide a live lock (or race-create a second).
  const hit = issues.find((i) => i.state === 'open') || issues[0]
  return hit
    ? { number: hit.number, body: hit.body || '', state: hit.state, html_url: hit.html_url }
    : null
}

/** Locks older than this are auto-closed so a dead Automation cannot block /go. */
export const LOCK_STALE_MS = 20 * 60 * 1000

export function parseLockedAtMs(body: string | null | undefined): number | null {
  if (!body) return null
  const m = body.match(/^locked_at:\s*(.+)$/m)
  const raw = m?.[1]?.trim()
  if (!raw) return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : null
}

export function isLockStale(
  body: string | null | undefined,
  nowMs: number = Date.now(),
  maxAgeMs: number = LOCK_STALE_MS,
): boolean {
  const lockedAt = parseLockedAtMs(body)
  // Missing timestamp → treat as stale (legacy / broken locks).
  if (lockedAt == null) return true
  return nowMs - lockedAt >= maxAgeMs
}

export async function closeIssue(
  cfg: FeedbackConfig,
  issueNumber: number,
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!cfg.githubToken) {
    return { ok: false, status: 0, error: 'FEEDBACK_GITHUB_TOKEN missing' }
  }
  const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/issues/${issueNumber}`, {
    method: 'PATCH',
    headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: 'closed' }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    return {
      ok: false,
      status: res.status,
      error: `close #${issueNumber} HTTP ${res.status}: ${detail.slice(0, 120)}`,
    }
  }
  return { ok: true }
}

/** All open lock issues (duplicates possible after a race). */
export async function listOpenLocks(
  cfg: FeedbackConfig,
  fetchImpl: FetchLike = fetch,
): Promise<Array<{ number: number; body: string }>> {
  if (!cfg.githubToken) return []
  const url = new URL(`${apiBase(cfg.githubRepo)}/issues`)
  url.searchParams.set('state', 'open')
  url.searchParams.set('labels', cfg.queueLabel)
  url.searchParams.set('per_page', '50')
  const res = await fetchImpl(url, { headers: headers(cfg.githubToken) })
  if (!res.ok) return []
  const data = (await res.json()) as Array<{
    number: number
    title: string
    body: string
    pull_request?: unknown
  }>
  return data
    .filter((i) => !i.pull_request && i.title === cfg.lockIssueTitle)
    .map((i) => ({ number: i.number, body: i.body || '' }))
}

export async function releaseStaleLocks(
  cfg: FeedbackConfig,
  fetchImpl: FetchLike = fetch,
  nowMs: number = Date.now(),
): Promise<{ closed: number[]; failed: string[] }> {
  const locks = await listOpenLocks(cfg, fetchImpl)
  const closed: number[] = []
  const failed: string[] = []
  for (const lock of locks) {
    if (!isLockStale(lock.body, nowMs)) continue
    const result = await closeIssue(cfg, lock.number, fetchImpl)
    if (result.ok) closed.push(lock.number)
    else failed.push(result.error)
  }
  return { closed, failed }
}

export async function releaseAllLocks(
  cfg: FeedbackConfig,
  fetchImpl: FetchLike = fetch,
): Promise<{ closed: number[]; failed: string[] }> {
  const locks = await listOpenLocks(cfg, fetchImpl)
  const closed: number[] = []
  const failed: string[] = []
  for (const lock of locks) {
    const result = await closeIssue(cfg, lock.number, fetchImpl)
    if (result.ok) closed.push(lock.number)
    else failed.push(result.error)
  }
  return { closed, failed }
}

export async function closeIssueNumbers(
  cfg: FeedbackConfig,
  numbers: number[],
  fetchImpl: FetchLike = fetch,
): Promise<{ closed: number[]; failed: string[] }> {
  const closed: number[] = []
  const failed: string[] = []
  for (const n of numbers) {
    const result = await closeIssue(cfg, n, fetchImpl)
    if (result.ok) closed.push(n)
    else if (result.status === 404) continue
    else failed.push(result.error)
  }
  return { closed, failed }
}

export async function readLockState(
  cfg: FeedbackConfig,
  fetchImpl: FetchLike = fetch,
): Promise<{ locked: boolean; body: string | null; staleReleased?: number[] }> {
  const stale = await releaseStaleLocks(cfg, fetchImpl)
  const issue = await findIssueByTitle(cfg, cfg.lockIssueTitle, fetchImpl)
  if (!issue || issue.state !== 'open') {
    return { locked: false, body: null, staleReleased: stale.closed }
  }
  return { locked: true, body: issue.body, staleReleased: stale.closed }
}

export async function acquireLock(
  cfg: FeedbackConfig,
  detail: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true; issueNumber: number } | { ok: false; reason: string }> {
  if (!cfg.githubToken) return { ok: false, reason: 'no github token' }
  await releaseStaleLocks(cfg, fetchImpl)
  const existing = await findIssueByTitle(cfg, cfg.lockIssueTitle, fetchImpl)
  if (existing && existing.state === 'open') {
    return { ok: false, reason: 'already locked' }
  }
  const body = [
    '<!-- sink-feedback-lock -->',
    detail,
    `locked_at: ${new Date().toISOString()}`,
  ].join('\n')
  if (existing) {
    const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/issues/${existing.number}`, {
      method: 'PATCH',
      headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: 'open', body }),
    })
    if (!res.ok) return { ok: false, reason: `reopen lock failed HTTP ${res.status}` }
    return { ok: true, issueNumber: existing.number }
  }
  const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/issues`, {
    method: 'POST',
    headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: cfg.lockIssueTitle,
      body,
      labels: [cfg.queueLabel],
    }),
  })
  if (!res.ok) return { ok: false, reason: `create lock failed HTTP ${res.status}` }
  const created = (await res.json().catch(() => ({}))) as { number?: number }
  if (!created.number) return { ok: false, reason: 'create lock missing number' }
  return { ok: true, issueNumber: created.number }
}

export function parseLastMergeBody(body: string): LastMergeRecord {
  const get = (key: string): string | null => {
    const m = body.match(new RegExp(`^${key}:\\s*(.*)$`, 'm'))
    const v = m?.[1]?.trim()
    return v ? v : null
  }
  const prRaw = get('pr_number')
  const prNumber = prRaw && /^\d+$/.test(prRaw) ? Number(prRaw) : null
  return {
    prNumber,
    prUrl: get('pr_url'),
    mergeSha: get('merge_sha'),
    mergedAt: get('merged_at'),
    raw: body,
  }
}

export async function readLastMerge(
  cfg: FeedbackConfig,
  fetchImpl: FetchLike = fetch,
): Promise<LastMergeRecord | null> {
  const issue = await findIssueByTitle(cfg, cfg.lastMergeIssueTitle, fetchImpl)
  if (!issue || !issue.body.trim()) return null
  return parseLastMergeBody(issue.body)
}

export function buildLastMergeBody(input: {
  prNumber: number | string
  prUrl: string
  mergeSha?: string | null
  mergedAt?: string | null
}): string {
  return [
    '<!-- sink-feedback-last-merge -->',
    `pr_number: ${input.prNumber}`,
    `pr_url: ${input.prUrl}`,
    `merge_sha: ${input.mergeSha || ''}`,
    `merged_at: ${input.mergedAt || new Date().toISOString()}`,
  ].join('\n')
}

export async function writeLastMerge(
  cfg: FeedbackConfig,
  input: {
    prNumber: number | string
    prUrl: string
    mergeSha?: string | null
    mergedAt?: string | null
  },
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true; issueNumber: number } | { ok: false; error: string }> {
  if (!cfg.githubToken) {
    return { ok: false, error: 'FEEDBACK_GITHUB_TOKEN missing' }
  }
  const body = buildLastMergeBody(input)
  const existing = await findIssueByTitle(cfg, cfg.lastMergeIssueTitle, fetchImpl)
  if (existing) {
    const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/issues/${existing.number}`, {
      method: 'PATCH',
      headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: 'open',
        title: cfg.lastMergeIssueTitle,
        body,
      }),
    })
    if (!res.ok) {
      return { ok: false, error: `update last-merge HTTP ${res.status}` }
    }
    return { ok: true, issueNumber: existing.number }
  }
  await ensureLabel(cfg, fetchImpl)
  const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/issues`, {
    method: 'POST',
    headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: cfg.lastMergeIssueTitle,
      body,
      labels: [cfg.queueLabel],
    }),
  })
  if (!res.ok) {
    return { ok: false, error: `create last-merge HTTP ${res.status}` }
  }
  const created = (await res.json().catch(() => ({}))) as { number?: number }
  if (!created.number) return { ok: false, error: 'create last-merge missing number' }
  return { ok: true, issueNumber: created.number }
}

/** Close an issue and optionally leave a comment first. */
export async function closeIssueWithComment(
  cfg: FeedbackConfig,
  issueNumber: number,
  comment: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!cfg.githubToken) {
    return { ok: false, status: 0, error: 'FEEDBACK_GITHUB_TOKEN missing' }
  }
  if (comment && comment.trim()) {
    const c = await fetchImpl(
      `${apiBase(cfg.githubRepo)}/issues/${issueNumber}/comments`,
      {
        method: 'POST',
        headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: comment.trim() }),
      },
    )
    if (!c.ok && c.status !== 404) {
      const detail = await c.text().catch(() => '')
      return {
        ok: false,
        status: c.status,
        error: `comment #${issueNumber} HTTP ${c.status}: ${detail.slice(0, 120)}`,
      }
    }
  }
  return closeIssue(cfg, issueNumber, fetchImpl)
}

export type StatusMessageRecord = {
  messageId: number | null
  chatId: string | null
  threadId: string | null
  updatedAt: string | null
  raw: string
  issueNumber: number | null
}

export function parseStatusMessageBody(body: string): StatusMessageRecord {
  const get = (key: string): string | null => {
    const m = body.match(new RegExp(`^${key}:\\s*(.*)$`, 'm'))
    const v = m?.[1]?.trim()
    return v ? v : null
  }
  const idRaw = get('telegram_message_id')
  const messageId = idRaw && /^\d+$/.test(idRaw) ? Number(idRaw) : null
  return {
    messageId,
    chatId: get('telegram_chat_id'),
    threadId: get('telegram_message_thread_id'),
    updatedAt: get('updated_at'),
    raw: body,
    issueNumber: null,
  }
}

export function buildStatusMessageBody(input: {
  messageId: number | string
  chatId: number | string
  threadId?: number | string | null
  text?: string | null
}): string {
  const thread =
    input.threadId != null && input.threadId !== ''
      ? String(input.threadId)
      : ''
  const clipped = String(input.text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
  return [
    '<!-- sink-feedback-status -->',
    `telegram_message_id: ${input.messageId}`,
    `telegram_chat_id: ${input.chatId}`,
    `telegram_message_thread_id: ${thread}`,
    `updated_at: ${new Date().toISOString()}`,
    clipped ? `last_text: ${clipped}` : null,
  ]
    .filter(Boolean)
    .join('\n')
}

export async function readStatusMessage(
  cfg: FeedbackConfig,
  fetchImpl: FetchLike = fetch,
): Promise<StatusMessageRecord | null> {
  const issue = await findIssueByTitle(cfg, cfg.statusIssueTitle, fetchImpl)
  if (!issue || !issue.body.trim()) return null
  const parsed = parseStatusMessageBody(issue.body)
  return { ...parsed, issueNumber: issue.number }
}

export async function writeStatusMessage(
  cfg: FeedbackConfig,
  input: {
    messageId: number | string
    chatId: number | string
    threadId?: number | string | null
    text?: string | null
  },
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true; issueNumber: number } | { ok: false; error: string }> {
  if (!cfg.githubToken) {
    return { ok: false, error: 'FEEDBACK_GITHUB_TOKEN missing' }
  }
  const body = buildStatusMessageBody(input)
  const existing = await findIssueByTitle(cfg, cfg.statusIssueTitle, fetchImpl)
  if (existing) {
    const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/issues/${existing.number}`, {
      method: 'PATCH',
      headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: 'open',
        title: cfg.statusIssueTitle,
        body,
      }),
    })
    if (!res.ok) {
      return { ok: false, error: `update status issue HTTP ${res.status}` }
    }
    return { ok: true, issueNumber: existing.number }
  }
  await ensureLabel(cfg, fetchImpl)
  const res = await fetchImpl(`${apiBase(cfg.githubRepo)}/issues`, {
    method: 'POST',
    headers: { ...headers(cfg.githubToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: cfg.statusIssueTitle,
      body,
      labels: [cfg.queueLabel],
    }),
  })
  if (!res.ok) {
    return { ok: false, error: `create status issue HTTP ${res.status}` }
  }
  const created = (await res.json().catch(() => ({}))) as { number?: number }
  if (!created.number) return { ok: false, error: 'create status missing number' }
  return { ok: true, issueNumber: created.number }
}
