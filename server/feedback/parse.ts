export type FeedbackIntent =
  | { kind: 'enqueue'; text: string }
  | { kind: 'go' }
  | { kind: 'revert' }
  | { kind: 'status' }
  | { kind: 'unlock' }
  | { kind: 'done'; issueNumbers: number[] }
  | { kind: 'ignore' }

/** Parse `/done 37 38` / `/done 37,38` into issue numbers. */
export function parseDoneIssueNumbers(raw: string): number[] {
  const parts = String(raw || '')
    .replace(/^\/done(?:@\w+)?/i, '')
    .split(/[\s,;]+/)
    .map((p) => p.replace(/^#/, '').trim())
    .filter(Boolean)
  const nums: number[] = []
  const seen = new Set<number>()
  for (const p of parts) {
    if (!/^\d+$/.test(p)) continue
    const n = Number(p)
    if (!Number.isFinite(n) || n <= 0 || seen.has(n)) continue
    seen.add(n)
    nums.push(n)
  }
  return nums
}

/** Parse a Telegram message text into a feedback intent. Prefix match is case-insensitive. */
export function parseFeedbackMessage(text: string, prefix: string): FeedbackIntent {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim()
  if (!raw) return { kind: 'ignore' }

  const command = raw.split(/\s+/)[0]!.toLowerCase().replace(/@\w+$/, '')
  if (command === '/go') return { kind: 'go' }
  if (command === '/revert') return { kind: 'revert' }
  if (command === '/status') return { kind: 'status' }
  if (command === '/unlock') return { kind: 'unlock' }
  if (command === '/done') {
    const issueNumbers = parseDoneIssueNumbers(raw)
    if (!issueNumbers.length) return { kind: 'ignore' }
    return { kind: 'done', issueNumbers }
  }

  const normalizedPrefix = prefix.trim().toLowerCase()
  const lower = raw.toLowerCase()
  if (lower.startsWith(normalizedPrefix)) {
    let rest = raw.slice(normalizedPrefix.length).trim()
    // Allow "#правка:" or "#правка —"
    rest = rest.replace(/^[:\-–—]\s*/, '')
    if (!rest) return { kind: 'ignore' }
    return { kind: 'enqueue', text: rest }
  }

  return { kind: 'ignore' }
}

/**
 * User whitelist. `*` means any non-bot sender already in the allowed chat/topic
 * (chat/thread filters still apply). Numeric ids are exact matches.
 */
export function isAllowedUser(userId: number | string, allowed: Set<string>): boolean {
  if (allowed.has('*')) return true
  return allowed.has(String(userId))
}

/**
 * Admin check for /go and /revert. Never treats `*` as allow-all — only numeric ids.
 */
export function isAdminUser(userId: number | string, admins: Set<string>): boolean {
  if (!admins.size) return false
  return admins.has(String(userId))
}

/** Strip quotes/whitespace so Cursor secret paste quirks still match Telegram ids. */
export function sanitizeTelegramId(value: number | string | null | undefined): string | null {
  if (value == null) return null
  let s = String(value).trim()
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim()
  }
  return s || null
}

export function isAllowedChat(chatId: number | string, expected: string | null): boolean {
  const want = sanitizeTelegramId(expected)
  const got = sanitizeTelegramId(chatId)
  if (!want || !got) return false
  if (got === want) return true
  try {
    return BigInt(got) === BigInt(want)
  } catch {
    return false
  }
}

/**
 * Forum topic filter. If expectedThreadId is unset, all topics (and non-forum
 * messages) are accepted. If set, only that message_thread_id is processed.
 */
export function isAllowedThread(
  messageThreadId: number | string | undefined | null,
  expectedThreadId: string | null,
): boolean {
  const want = sanitizeTelegramId(expectedThreadId)
  if (!want) return true
  const got = sanitizeTelegramId(messageThreadId)
  if (!got) return false
  if (got === want) return true
  try {
    return BigInt(got) === BigInt(want)
  } catch {
    return false
  }
}

/** Safe health hint — never the full chat/thread id. */
export function idHint(value: string | null): {
  configured: boolean
  length: number
  suffix: string | null
  looksLikeGroup: boolean
} {
  const cleaned = sanitizeTelegramId(value)
  if (!cleaned) {
    return { configured: false, length: 0, suffix: null, looksLikeGroup: false }
  }
  const digits = cleaned.replace(/^-/, '')
  return {
    configured: true,
    length: cleaned.length,
    suffix: digits.length >= 4 ? digits.slice(-4) : digits,
    looksLikeGroup: cleaned.startsWith('-100'),
  }
}
