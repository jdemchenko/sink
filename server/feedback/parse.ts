export type FeedbackIntent =
  | { kind: 'enqueue'; text: string }
  | { kind: 'go' }
  | { kind: 'revert' }
  | { kind: 'status' }
  | { kind: 'ignore' }

/** Parse a Telegram message text into a feedback intent. Prefix match is case-insensitive. */
export function parseFeedbackMessage(text: string, prefix: string): FeedbackIntent {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim()
  if (!raw) return { kind: 'ignore' }

  const command = raw.split(/\s+/)[0]!.toLowerCase().replace(/@\w+$/, '')
  if (command === '/go') return { kind: 'go' }
  if (command === '/revert') return { kind: 'revert' }
  if (command === '/status') return { kind: 'status' }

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

export function isAllowedChat(chatId: number | string, expected: string | null): boolean {
  if (!expected) return false
  return String(chatId) === String(expected)
}

/**
 * Forum topic filter. If expectedThreadId is unset, all topics (and non-forum
 * messages) are accepted. If set, only that message_thread_id is processed.
 */
export function isAllowedThread(
  messageThreadId: number | string | undefined | null,
  expectedThreadId: string | null,
): boolean {
  if (!expectedThreadId) return true
  if (messageThreadId == null || messageThreadId === '') return false
  return String(messageThreadId) === String(expectedThreadId)
}
