/**
 * Run from GitHub Actions on PR merge into main.
 * Closes referenced sink-feedback issues and upserts sink-feedback-last-merge.
 */
import { getFeedbackConfig } from '../server/feedback/config.ts'
import { parseClosingIssueNumbers } from '../server/feedback/closingRefs.ts'
import {
  closeIssueWithComment,
  writeLastMerge,
} from '../server/feedback/githubQueue.ts'

async function main(): Promise<void> {
  const prNumber = Number(process.env.PR_NUMBER || '')
  const prUrl = String(process.env.PR_URL || '').trim()
  const prTitle = String(process.env.PR_TITLE || '')
  const prBody = String(process.env.PR_BODY || '')
  const mergeSha = String(process.env.MERGE_SHA || '').trim() || null
  const mergedAt = String(process.env.MERGED_AT || '').trim() || new Date().toISOString()

  if (!Number.isFinite(prNumber) || prNumber <= 0 || !prUrl) {
    throw new Error('PR_NUMBER and PR_URL are required')
  }

  // Prefer FEEDBACK_GITHUB_TOKEN when present; fall back to Actions GITHUB_TOKEN.
  if (!process.env.FEEDBACK_GITHUB_TOKEN && process.env.GITHUB_TOKEN) {
    process.env.FEEDBACK_GITHUB_TOKEN = process.env.GITHUB_TOKEN
  }

  const cfg = getFeedbackConfig()
  if (!cfg.githubToken) {
    throw new Error('No GitHub token available for feedback sync')
  }

  const refs = parseClosingIssueNumbers(prTitle, prBody)
  const closed: number[] = []
  const skipped: string[] = []
  for (const n of refs) {
    const comment = `исправлено в main, PR #${prNumber} (${prUrl})`
    const result = await closeIssueWithComment(cfg, n, comment)
    if (result.ok) closed.push(n)
    else skipped.push(`#${n}: ${result.error}`)
  }

  const saved = await writeLastMerge(cfg, {
    prNumber,
    prUrl,
    mergeSha,
    mergedAt,
  })
  if (!saved.ok) {
    throw new Error(`last-merge write failed: ${saved.error}`)
  }

  console.log(
    JSON.stringify({
      ok: true,
      prNumber,
      closed,
      skipped,
      lastMergeIssue: saved.issueNumber,
      refs,
    }),
  )
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
