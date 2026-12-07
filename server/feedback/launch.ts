import type { FeedbackConfig } from './config.ts'
import { launchConfigured } from './config.ts'

type FetchLike = typeof fetch

export type LaunchMode = 'go' | 'revert'

export type LaunchResult =
  | {
      ok: true
      via: 'inbox' | 'automation' | 'cloud-agents-api'
      detail: string
      comment?: string
    }
  | { ok: false; error: string }

export type LaunchContext = {
  queueIssueNumbers?: number[]
  lockIssueNumber?: number
}

const GO_PROMPT = `You are the Sink Telegram feedback processor for jdemchenko/sink.

Read ALL open GitHub issues with label \`sink-feedback\` EXCEPT titles \`sink-feedback-lock\` and \`sink-feedback-last-merge\`.
Each issue body has the change request plus telegram_message_id / telegram_chat_id / telegram_user_id / telegram_message_thread_id (forum topic).

Tasks:
1. Deduplicate and group related requests into the smallest sensible set of PRs.
2. Implement, verify (build/lint/tests as practical), open PR(s) labeled \`sink-feedback-pr\`.
3. When CI/verification is green, MERGE automatically.
4. Close the processed queue issues.
5. Update (or create) issue titled \`sink-feedback-last-merge\` with lines:
   pr_number: <n>
   pr_url: <url>
   merge_sha: <sha>
   merged_at: <ISO>
6. Close the open issue titled \`sink-feedback-lock\` when finished (success or stop).
7. Report progress via Telegram Bot API using secret TELEGRAM_FEEDBACK_BOT_TOKEN (never print the token): sendMessage to chat TELEGRAM_FEEDBACK_CHAT_ID, reply_to_message_id = telegram_message_id, and if telegram_message_thread_id is non-empty also set message_thread_id to that value (forum topic — otherwise the reply lands in General). Short RU: «взято в работу», PR link, «смержено», or errors.
8. On logic conflict, ambiguity, or failing checks: do NOT merge; reply to the original Telegram messages (same message_thread_id) explaining what Ivan must clarify; leave those queue issues open; close the lock; stop. Next /go continues.

Never ask for secret values in Telegram or commit secrets.`

const REVERT_PROMPT = `You are the Sink Telegram feedback revert agent for jdemchenko/sink.

1. Read the issue titled \`sink-feedback-last-merge\` for pr_number / merge_sha / pr_url.
2. Revert that auto-merge (prefer \`git revert\` of merge_sha, or GitHub revert of the PR). Open/merge a revert PR only if needed; prefer direct revert+push to main when safe and CI would pass.
3. Report in Telegram group TELEGRAM_FEEDBACK_CHAT_ID via TELEGRAM_FEEDBACK_BOT_TOKEN: short RU «откат …» with PR/commit link, or the blocker. If TELEGRAM_FEEDBACK_THREAD_ID is set (or a queue issue has telegram_message_thread_id), include message_thread_id so the reply stays in the forum topic.
4. Close \`sink-feedback-lock\` when done.
5. Do not process the \`sink-feedback\` queue unless required to finish the revert.

Never ask for secret values in chat.`

export function promptForMode(mode: LaunchMode): string {
  return mode === 'revert' ? REVERT_PROMPT : GO_PROMPT
}

/** Exact wake comment posted on the feedback-inbox PR. */
export function buildInboxWakeComment(
  mode: LaunchMode,
  ctx: LaunchContext,
): string {
  const lock =
    ctx.lockIssueNumber != null ? `lock=#${ctx.lockIssueNumber}` : 'lock=#?'
  if (mode === 'revert') {
    return `/revert ${lock}`
  }
  const queue = (ctx.queueIssueNumbers || []).join(',')
  return `/go queue=${queue || '?'} ${lock}`
}

async function postInboxComment(
  cfg: FeedbackConfig,
  body: string,
  fetchImpl: FetchLike,
): Promise<LaunchResult> {
  if (!cfg.githubToken || !cfg.inboxPrNumber) {
    return {
      ok: false,
      error: 'Inbox mode needs FEEDBACK_GITHUB_TOKEN and FEEDBACK_INBOX_PR',
    }
  }
  const res = await fetchImpl(
    `https://api.github.com/repos/${cfg.githubRepo}/issues/${cfg.inboxPrNumber}/comments`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${cfg.githubToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'sink-feedback-bridge',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ body }),
    },
  )
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    const hint =
      res.status === 403
        ? ' — у FEEDBACK_GITHUB_TOKEN нет Pull requests: Read and write (GitHub → Settings → Fine-grained tokens → этот токен → Repository permissions → Pull requests → Read and write → Save)'
        : ''
    return {
      ok: false,
      error: `Inbox PR comment HTTP ${res.status}: ${detail.slice(0, 120)}${hint}`,
    }
  }
  return {
    ok: true,
    via: 'inbox',
    detail: `PR #${cfg.inboxPrNumber}`,
    comment: body,
  }
}

export async function launchFeedbackAgent(
  cfg: FeedbackConfig,
  mode: LaunchMode,
  fetchImpl: FetchLike = fetch,
  ctx: LaunchContext = {},
): Promise<LaunchResult> {
  if (!launchConfigured(cfg)) {
    return {
      ok: false,
      error:
        cfg.launchTarget === 'inbox'
          ? 'Не настроен inbox: нужен FEEDBACK_GITHUB_TOKEN и FEEDBACK_INBOX_PR.'
          : 'Не настроен запуск агента: задай FEEDBACK_CURSOR_AUTOMATION_URL или FEEDBACK_CLOUD_AGENT_API_KEY.',
    }
  }

  if (cfg.launchTarget === 'inbox') {
    return postInboxComment(cfg, buildInboxWakeComment(mode, ctx), fetchImpl)
  }

  if (cfg.automationUrl) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (cfg.automationAuth) {
      headers.Authorization = cfg.automationAuth.includes(' ')
        ? cfg.automationAuth
        : `Bearer ${cfg.automationAuth}`
    }
    const res = await fetchImpl(cfg.automationUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        source: 'sink-telegram-feedback',
        mode,
        repo: cfg.githubRepo,
        queue: ctx.queueIssueNumbers || [],
        lock: ctx.lockIssueNumber ?? null,
        triggeredAt: new Date().toISOString(),
      }),
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      return {
        ok: false,
        error: `Automation webhook HTTP ${res.status}: ${detail.slice(0, 180)}`,
      }
    }
    return { ok: true, via: 'automation', detail: `HTTP ${res.status}` }
  }

  // Fallback: Cloud Agents API v0 launch (Basic auth, empty password).
  const prompt = promptForMode(mode)
  const res = await fetchImpl('https://api.cursor.com/v0/agents', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(`${cfg.cloudAgentApiKey}:`).toString('base64')}`,
    },
    body: JSON.stringify({
      prompt: { text: prompt },
      source: {
        repository: cfg.cloudAgentRepoUrl,
        ref: cfg.cloudAgentRef,
      },
      target: { autoCreatePr: true },
    }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    return {
      ok: false,
      error: `Cloud Agents API HTTP ${res.status}: ${detail.slice(0, 180)}`,
    }
  }
  const data = (await res.json().catch(() => ({}))) as { id?: string }
  return {
    ok: true,
    via: 'cloud-agents-api',
    detail: data.id ? `agent ${data.id}` : 'launched',
  }
}
