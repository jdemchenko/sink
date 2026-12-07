import type { FeedbackConfig } from './config.ts'
import { parseReportCommand } from './report.ts'

type FetchLike = typeof fetch

const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

export type TrustedCommentResult =
  | {
      ok: true
      commentId: number
      text: string
      authorAssociation: string
      authorLogin: string | null
      issueUrl: string | null
    }
  | { ok: false; status: number; error: string }

/**
 * Load an issue/PR comment by id and accept it only when the author is a
 * repo collaborator (OWNER/MEMBER/COLLABORATOR) and the body is a /report.
 * Optionally require the comment to sit on the inbox PR.
 */
export async function resolveTrustedReportComment(
  cfg: FeedbackConfig,
  commentId: number,
  fetchImpl: FetchLike = fetch,
): Promise<TrustedCommentResult> {
  if (!cfg.githubToken) {
    return { ok: false, status: 503, error: 'FEEDBACK_GITHUB_TOKEN missing' }
  }
  if (!Number.isFinite(commentId) || commentId <= 0) {
    return { ok: false, status: 400, error: 'commentId must be a positive number' }
  }

  const res = await fetchImpl(
    `https://api.github.com/repos/${cfg.githubRepo}/issues/comments/${commentId}`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${cfg.githubToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'sink-feedback-bridge',
      },
    },
  )
  if (res.status === 404) {
    return { ok: false, status: 404, error: `comment ${commentId} not found` }
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    return {
      ok: false,
      status: 502,
      error: `GitHub comment HTTP ${res.status}: ${detail.slice(0, 160)}`,
    }
  }

  const data = (await res.json().catch(() => ({}))) as {
    id?: number
    body?: string
    author_association?: string
    user?: { login?: string } | null
    html_url?: string
    issue_url?: string
  }

  const association = String(data.author_association || '').toUpperCase()
  if (!TRUSTED_ASSOCIATIONS.has(association)) {
    return {
      ok: false,
      status: 403,
      error: `comment author_association ${association || 'unknown'} is not trusted`,
    }
  }

  if (cfg.inboxPrNumber && data.issue_url) {
    const m = String(data.issue_url).match(/\/issues\/(\d+)$/)
    const issueNumber = m ? Number(m[1]) : null
    if (issueNumber !== cfg.inboxPrNumber) {
      return {
        ok: false,
        status: 403,
        error: `comment must be on inbox PR #${cfg.inboxPrNumber}`,
      }
    }
  }

  const text = parseReportCommand(String(data.body || ''))
  if (!text) {
    return {
      ok: false,
      status: 400,
      error: 'comment body must be a /report … command with non-empty text',
    }
  }

  return {
    ok: true,
    commentId: data.id ?? commentId,
    text,
    authorAssociation: association,
    authorLogin: data.user?.login || null,
    issueUrl: data.html_url || null,
  }
}

export function parseCommentId(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.trunc(raw)
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number(raw.trim())
  return null
}
