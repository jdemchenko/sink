/**
 * Unit tests for the Telegram feedback bridge (no real secrets / network).
 * Run: node scripts/test-feedback-bridge.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function runTs(code) {
  const result = spawnSync(
    'npx',
    ['tsx', '-e', code],
    { cwd: root, env: { ...process.env }, encoding: 'utf8' },
  )
  if (result.status !== 0) {
    console.error(result.stdout)
    console.error(result.stderr)
    throw new Error(`tsx exited ${result.status}`)
  }
  return result.stdout
}

// --- parse ---
{
  const out = runTs(`
import { parseFeedbackMessage, isAllowedUser, isAllowedChat } from './server/feedback/parse.ts'
const cases = [
  [parseFeedbackMessage('#правка починить seek', '#правка'), { kind: 'enqueue', text: 'починить seek' }],
  [parseFeedbackMessage('#Правка: кнопка', '#правка'), { kind: 'enqueue', text: 'кнопка' }],
  [parseFeedbackMessage('/go', '#правка'), { kind: 'go' }],
  [parseFeedbackMessage('/go@SinkFeedbackBot', '#правка'), { kind: 'go' }],
  [parseFeedbackMessage('/revert', '#правка'), { kind: 'revert' }],
  [parseFeedbackMessage('/status', '#правка'), { kind: 'status' }],
  [parseFeedbackMessage('просто текст', '#правка'), { kind: 'ignore' }],
  [parseFeedbackMessage('#правка', '#правка'), { kind: 'ignore' }],
]
for (const [got, want] of cases) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    console.error('FAIL', got, want)
    process.exit(1)
  }
}
if (!isAllowedUser(42, new Set(['42','7']))) process.exit(2)
if (isAllowedUser(99, new Set(['42']))) process.exit(3)
if (!isAllowedChat(-1001, '-1001')) process.exit(4)
if (isAllowedChat(-1002, '-1001')) process.exit(5)
console.log('parse:ok')
`)
  assert.match(out, /parse:ok/)
}

// --- issue body / title / last merge parse ---
{
  const out = runTs(`
import { buildIssueBody, buildIssueTitle, parseLastMergeBody } from './server/feedback/githubQueue.ts'
const body = buildIssueBody({
  text: 'fix player',
  telegramUserId: 1,
  telegramUsername: 'ivan',
  chatId: -100,
  messageId: 55,
})
if (!body.includes('telegram_message_id: 55')) process.exit(1)
if (!body.includes('fix player')) process.exit(2)
const title = buildIssueTitle('a'.repeat(100))
if (title.length > 90) process.exit(3)
const last = parseLastMergeBody('pr_number: 12\\npr_url: https://example/pr/12\\nmerge_sha: abcdef\\nmerged_at: 2026-01-01T00:00:00Z')
if (last.prNumber !== 12 || last.mergeSha !== 'abcdef') process.exit(4)
console.log('queue-helpers:ok')
`)
  assert.match(out, /queue-helpers:ok/)
}

// --- handler with mock fetch (enqueue + go) ---
{
  const out = runTs(`
;(async () => {
process.env.TELEGRAM_FEEDBACK_BOT_TOKEN = 'tok'
process.env.TELEGRAM_FEEDBACK_CHAT_ID = '-100'
process.env.TELEGRAM_FEEDBACK_ALLOWED_USER_IDS = '7'
process.env.TELEGRAM_FEEDBACK_ADMIN_USER_IDS = '7'
process.env.FEEDBACK_GITHUB_TOKEN = 'gh'
process.env.FEEDBACK_CURSOR_AUTOMATION_URL = 'https://example.test/hook'
process.env.FEEDBACK_CURSOR_AUTOMATION_AUTH = 'Bearer test-key'

const { getFeedbackConfig } = await import('./server/feedback/config.ts')
const { handleTelegramFeedbackUpdate, verifyWebhookSecret } = await import('./server/feedback/handler.ts')

if (!verifyWebhookSecret('abc', 'abc')) process.exit(10)
if (verifyWebhookSecret('nope', 'abc')) process.exit(11)
if (!verifyWebhookSecret(null, null)) process.exit(12)

const calls = []
const fetchImpl = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || 'GET', body: init.body })
  const u = String(url)
  if (u.includes('api.github.com') && u.endsWith('/labels/sink-feedback')) {
    return new Response(JSON.stringify({ name: 'sink-feedback' }), { status: 200 })
  }
  if (u.includes('/repos/') && u.includes('/issues') && (init.method || 'GET') === 'POST') {
    const parsed = JSON.parse(String(init.body || '{}'))
    if (parsed.title === 'sink-feedback-lock') {
      return new Response(JSON.stringify({ number: 2, title: parsed.title, body: parsed.body, html_url: 'https://gh/2', state: 'open' }), { status: 201 })
    }
    return new Response(JSON.stringify({ number: 99, title: parsed.title, body: parsed.body, html_url: 'https://gh/99', state: 'open' }), { status: 201 })
  }
  if (u.includes('/repos/') && u.includes('/issues') && (init.method || 'GET') === 'GET') {
    const openFeedback = [{ number: 99, title: 'feedback: x', body: 'x', html_url: 'https://gh/99', state: 'open' }]
    return new Response(JSON.stringify(openFeedback), { status: 200 })
  }
  if (u.includes('api.telegram.org')) {
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  if (u.includes('example.test/hook')) {
    return new Response('ok', { status: 200 })
  }
  return new Response('nope', { status: 404 })
}

const cfg = getFeedbackConfig()
if (!cfg.enabled) process.exit(20)

const queued = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 10,
    text: '#правка кнопка shuffle',
    chat: { id: -100 },
    from: { id: 7, username: 'ivan' },
  },
}, fetchImpl)
if (!queued.body.queued || queued.body.issue !== 99) {
  console.error(queued)
  process.exit(21)
}

const denied = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 11,
    text: '#правка хак',
    chat: { id: -100 },
    from: { id: 999 },
  },
}, fetchImpl)
if (!denied.body.denied) process.exit(22)

const go = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 12,
    text: '/go',
    chat: { id: -100 },
    from: { id: 7 },
  },
}, fetchImpl)
if (!go.body.launched || go.body.via !== 'automation') {
  console.error(go, calls.slice(-5))
  process.exit(23)
}

const wrongChat = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 13,
    text: '/go',
    chat: { id: -999 },
    from: { id: 7 },
  },
}, fetchImpl)
if (!wrongChat.body.ignored) process.exit(24)

console.log('handler:ok')
})().catch((err) => { console.error(err); process.exit(1) })
`)
  assert.match(out, /handler:ok/)
}

// --- health route mounts without secrets ---
{
  const out = runTs(`
;(async () => {
delete process.env.TELEGRAM_FEEDBACK_BOT_TOKEN
delete process.env.FEEDBACK_GITHUB_TOKEN
const { createApp } = await import('./server/app.ts')
const app = createApp()
const server = app.listen(0)
await new Promise((r) => server.once('listening', r))
const { port } = server.address()
const res = await fetch('http://127.0.0.1:' + port + '/api/telegram/feedback/health')
const json = await res.json()
await new Promise((r) => server.close(r))
if (!json.ok || json.enabled !== false) {
  console.error(json)
  process.exit(1)
}
console.log('health:ok')
})().catch((err) => { console.error(err); process.exit(1) })
`)
  assert.match(out, /health:ok/)
}

console.log('all feedback bridge tests passed')
