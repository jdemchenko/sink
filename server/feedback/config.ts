export type FeedbackLaunchTarget = 'inbox' | 'automation'

export type FeedbackConfig = {
  enabled: boolean
  botToken: string | null
  chatId: string | null
  allowedUserIds: Set<string>
  adminUserIds: Set<string>
  webhookSecret: string | null
  githubToken: string | null
  githubRepo: string
  feedbackPrefix: string
  queueLabel: string
  lockIssueTitle: string
  lastMergeIssueTitle: string
  /** Sticky Telegram status message_id lives in this meta-issue body. */
  statusIssueTitle: string
  /** How /go and /revert wake work. Default: inbox (Project coordinator). */
  launchTarget: FeedbackLaunchTarget
  /** Draft PR number used as wake inbox (jdemchenko/sink#32). */
  inboxPrNumber: number | null
  automationUrl: string | null
  automationAuth: string | null
  cloudAgentApiKey: string | null
  cloudAgentRepoUrl: string
  cloudAgentRef: string
  /** Forum topic filter. Null = accept all topics. */
  threadId: string | null
}

/** Ivan's Sink forum (not secret). Stale Cursor env CHAT_ID/THREAD_ID are ignored. */
export const DEFAULT_FEEDBACK_CHAT_ID = '-1005674518406'
export const DEFAULT_FEEDBACK_THREAD_ID = '2'

/** Durable draft PR on branch `feedback-inbox` — wake channel for the Project coordinator. */
export const DEFAULT_FEEDBACK_INBOX_PR = 32

/** Default launch path: comment on inbox PR (not Cursor Automation). */
export const DEFAULT_FEEDBACK_LAUNCH_TARGET: FeedbackLaunchTarget = 'inbox'

function readEnv(name: string): string | null {
  const v = process.env[name]
  if (!v || !String(v).trim()) return null
  return String(v).trim()
}

function parseIdSet(raw: string | null): Set<string> {
  if (!raw) return new Set()
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  )
}

function parseLaunchTarget(raw: string | null): FeedbackLaunchTarget {
  const v = (raw || '').trim().toLowerCase()
  if (v === 'automation' || v === 'cloud' || v === 'agent') return 'automation'
  return DEFAULT_FEEDBACK_LAUNCH_TARGET
}

/** Feedback bridge config. Missing secrets → enabled=false (Login bot unaffected). */
export function getFeedbackConfig(): FeedbackConfig {
  const botToken = readEnv('TELEGRAM_FEEDBACK_BOT_TOKEN')
  // Chat/thread are public ids — hardcode defaults. Ignore broken
  // TELEGRAM_FEEDBACK_CHAT_ID / TELEGRAM_FEEDBACK_THREAD_ID secrets.
  // Explicit V2 overrides only when set.
  const chatId =
    readEnv('TELEGRAM_FEEDBACK_CHAT_ID_V2') || DEFAULT_FEEDBACK_CHAT_ID
  const threadId =
    readEnv('TELEGRAM_FEEDBACK_THREAD_ID_V2') || DEFAULT_FEEDBACK_THREAD_ID
  const githubToken = readEnv('FEEDBACK_GITHUB_TOKEN')
  const automationUrl = readEnv('FEEDBACK_CURSOR_AUTOMATION_URL')
  const automationAuth = readEnv('FEEDBACK_CURSOR_AUTOMATION_AUTH')
  const cloudAgentApiKey = readEnv('FEEDBACK_CLOUD_AGENT_API_KEY')
  const allowedUserIds = parseIdSet(readEnv('TELEGRAM_FEEDBACK_ALLOWED_USER_IDS'))
  const rawAdminIds = parseIdSet(readEnv('TELEGRAM_FEEDBACK_ADMIN_USER_IDS'))
  // `*` must never make everyone an admin (ALLOWED=* is for #правка only).
  const adminUserIds = new Set(
    [...rawAdminIds].filter((id) => id !== '*'),
  )
  // Admins are always allowed to submit #правка too (unless allow-list is already `*`).
  if (!allowedUserIds.has('*')) {
    for (const id of adminUserIds) allowedUserIds.add(id)
  }

  // Prefer V2 so a new Cursor Apps binding can redeploy without fighting a stale
  // TELEGRAM_FEEDBACK_WEBHOOK_SECRET value that never got Apply'd.
  const webhookSecret =
    readEnv('TELEGRAM_FEEDBACK_WEBHOOK_SECRET_V2') ||
    readEnv('TELEGRAM_FEEDBACK_WEBHOOK_SECRET')
  // Webhook secret is mandatory when the bridge is on — refuse unauthenticated posts.
  const enabled = Boolean(
    botToken && chatId && githubToken && allowedUserIds.size > 0 && webhookSecret,
  )

  // Never fall back admin → allowed when allowed is `*` (that would make everyone admin).
  // Default admin: Ivan (forum owner) when ADMIN secret is missing or only `*`.
  const DEFAULT_ADMIN_USER_ID = '122525134'
  const resolvedAdmins =
    adminUserIds.size > 0
      ? adminUserIds
      : allowedUserIds.has('*')
        ? new Set<string>([DEFAULT_ADMIN_USER_ID])
        : allowedUserIds

  const inboxPrRaw = readEnv('FEEDBACK_INBOX_PR')
  const inboxPrNumber = inboxPrRaw && /^\d+$/.test(inboxPrRaw)
    ? Number(inboxPrRaw)
    : DEFAULT_FEEDBACK_INBOX_PR

  return {
    enabled,
    botToken,
    chatId,
    allowedUserIds,
    adminUserIds: resolvedAdmins,
    webhookSecret,
    githubToken,
    githubRepo: readEnv('FEEDBACK_GITHUB_REPO') || 'jdemchenko/sink',
    feedbackPrefix: (readEnv('FEEDBACK_PREFIX') || '#правка').toLowerCase(),
    queueLabel: readEnv('FEEDBACK_QUEUE_LABEL') || 'sink-feedback',
    lockIssueTitle: readEnv('FEEDBACK_LOCK_ISSUE_TITLE') || 'sink-feedback-lock',
    lastMergeIssueTitle:
      readEnv('FEEDBACK_LAST_MERGE_ISSUE_TITLE') || 'sink-feedback-last-merge',
    statusIssueTitle:
      readEnv('FEEDBACK_STATUS_ISSUE_TITLE') || 'sink-feedback-status',
    launchTarget: parseLaunchTarget(readEnv('FEEDBACK_LAUNCH_TARGET')),
    inboxPrNumber,
    automationUrl,
    automationAuth,
    cloudAgentApiKey,
    cloudAgentRepoUrl:
      readEnv('FEEDBACK_CLOUD_AGENT_REPO_URL') || 'https://github.com/jdemchenko/sink',
    cloudAgentRef: readEnv('FEEDBACK_CLOUD_AGENT_REF') || 'main',
    threadId,
  }
}

export function launchConfigured(cfg: FeedbackConfig): boolean {
  if (cfg.launchTarget === 'inbox') {
    return Boolean(cfg.githubToken && cfg.inboxPrNumber)
  }
  return Boolean(cfg.automationUrl || cfg.cloudAgentApiKey)
}
