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
import { parseFeedbackMessage, isAllowedUser, isAdminUser, isAllowedChat, isAllowedThread, idHint } from './server/feedback/parse.ts'
import { isLockStale, parseLockedAtMs, LOCK_STALE_MS } from './server/feedback/githubQueue.ts'
import { parseClosingIssueNumbers } from './server/feedback/closingRefs.ts'
if (JSON.stringify(parseClosingIssueNumbers('Fixes #37', 'Closes #38', 'title (#30)')) !== JSON.stringify([30,37,38])) process.exit(18)
if (parseClosingIssueNumbers('no refs').length !== 0) process.exit(19)
const cases = [
  [parseFeedbackMessage('#правка починить seek', '#правка'), { kind: 'enqueue', text: 'починить seek' }],
  [parseFeedbackMessage('#Правка: кнопка', '#правка'), { kind: 'enqueue', text: 'кнопка' }],
  [parseFeedbackMessage('/go', '#правка'), { kind: 'go' }],
  [parseFeedbackMessage('/go@SinkFeedbackBot', '#правка'), { kind: 'go' }],
  [parseFeedbackMessage('/revert', '#правка'), { kind: 'revert' }],
  [parseFeedbackMessage('/status', '#правка'), { kind: 'status' }],
  [parseFeedbackMessage('/unlock', '#правка'), { kind: 'unlock' }],
  [parseFeedbackMessage('/unlock@SinkFeedbackBot', '#правка'), { kind: 'unlock' }],
  [parseFeedbackMessage('/done 37 38', '#правка'), { kind: 'done', issueNumbers: [37, 38] }],
  [parseFeedbackMessage('/done #37,38', '#правка'), { kind: 'done', issueNumbers: [37, 38] }],
  [parseFeedbackMessage('/done', '#правка'), { kind: 'ignore' }],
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
if (!isAllowedUser(999, new Set(['*']))) process.exit(3)
if (isAllowedUser(1, new Set(['2']))) process.exit(3)
if (isAdminUser(1, new Set(['*']))) process.exit(3)
if (!isAdminUser(7, new Set(['7']))) process.exit(3)
if (isAdminUser(99, new Set(['7']))) process.exit(3)
if (!isAllowedChat(-1001, '-1001')) process.exit(4)
if (isAllowedChat(-1002, '-1001')) process.exit(5)
if (!isAllowedChat(-1005674518406, ' "-1005674518406" ')) process.exit(4)
if (!isAllowedChat(-1005674518406, -1005674518406)) process.exit(4)
if (!isAllowedThread(2, null)) process.exit(6)
if (!isAllowedThread(undefined, null)) process.exit(7)
if (!isAllowedThread(2, '2')) process.exit(8)
if (!isAllowedThread(2, '"2"')) process.exit(8)
if (isAllowedThread(3, '2')) process.exit(9)
if (isAllowedThread(undefined, '2')) process.exit(10)
if (isAllowedThread(null, '2')) process.exit(11)
const hint = idHint('-1005674518406')
if (!hint.configured || !hint.looksLikeGroup || hint.suffix !== '8406') process.exit(12)
const now = Date.parse('2026-12-07T15:00:00.000Z')
if (!isLockStale('locked_at: 2026-12-07T14:00:00.000Z', now)) process.exit(13)
if (isLockStale('locked_at: 2026-12-07T14:50:00.000Z', now)) process.exit(14)
if (!isLockStale('no timestamp here', now)) process.exit(15)
if (parseLockedAtMs('locked_at: 2026-12-07T14:50:00.000Z') !== Date.parse('2026-12-07T14:50:00.000Z')) process.exit(16)
if (LOCK_STALE_MS !== 20 * 60 * 1000) process.exit(17)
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
  chatId: -1005674518406,
  messageId: 55,
  messageThreadId: 2,
})
if (!body.includes('telegram_message_id: 55')) process.exit(1)
if (!body.includes('telegram_message_thread_id: 2')) process.exit(2)
if (!body.includes('fix player')) process.exit(3)
const noThread = buildIssueBody({
  text: 'x',
  telegramUserId: 1,
  chatId: -100,
  messageId: 1,
})
if (!noThread.includes('telegram_message_thread_id: ')) process.exit(4)
if (noThread.match(/telegram_message_thread_id: \\S/)) process.exit(5)
const title = buildIssueTitle('a'.repeat(100))
if (title.length > 90) process.exit(6)
const last = parseLastMergeBody('pr_number: 12\\npr_url: https://example/pr/12\\nmerge_sha: abcdef\\nmerged_at: 2026-01-01T00:00:00Z')
if (last.prNumber !== 12 || last.mergeSha !== 'abcdef') process.exit(7)
console.log('queue-helpers:ok')
`)
  assert.match(out, /queue-helpers:ok/)
}

// --- handler with mock fetch (enqueue + go + forum thread) ---
{
  const out = runTs(`
;(async () => {
process.env.TELEGRAM_FEEDBACK_BOT_TOKEN = 'tok'
// Stale env must be ignored in favor of hardcoded defaults.
process.env.TELEGRAM_FEEDBACK_CHAT_ID = '-999'
process.env.TELEGRAM_FEEDBACK_THREAD_ID = '99'
process.env.TELEGRAM_FEEDBACK_ALLOWED_USER_IDS = '7'
process.env.TELEGRAM_FEEDBACK_ADMIN_USER_IDS = '7'
delete process.env.TELEGRAM_FEEDBACK_CHAT_ID_V2
delete process.env.TELEGRAM_FEEDBACK_THREAD_ID_V2
process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET = 'whsec'
process.env.FEEDBACK_GITHUB_TOKEN = 'gh'
process.env.FEEDBACK_LAUNCH_TARGET = 'automation'
process.env.FEEDBACK_CURSOR_AUTOMATION_URL = 'https://example.test/hook'
process.env.FEEDBACK_CURSOR_AUTOMATION_AUTH = 'Bearer test-key'

const { getFeedbackConfig, DEFAULT_FEEDBACK_CHAT_ID, DEFAULT_FEEDBACK_THREAD_ID } = await import('./server/feedback/config.ts')
const { handleTelegramFeedbackUpdate, verifyWebhookSecret } = await import('./server/feedback/handler.ts')
const { buildInboxWakeComment } = await import('./server/feedback/launch.ts')
if (buildInboxWakeComment('go', { queueIssueNumbers: [30, 31], lockIssueNumber: 28 }) !== '/go queue=30,31 lock=#28') process.exit(9)
if (buildInboxWakeComment('revert', { lockIssueNumber: 28 }) !== '/revert lock=#28') process.exit(9)

if (!verifyWebhookSecret('abc', 'abc')) process.exit(10)
if (verifyWebhookSecret('nope', 'abc')) process.exit(11)
if (verifyWebhookSecret(null, null)) process.exit(12)
if (verifyWebhookSecret('x', null)) process.exit(13)
if (verifyWebhookSecret(null, 'x')) process.exit(14)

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
    if (!/telegram_message_thread_id: \\d+/.test(String(parsed.body || ''))) {
      return new Response('missing thread in issue body', { status: 500 })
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
if (cfg.chatId !== DEFAULT_FEEDBACK_CHAT_ID) process.exit(20)
if (cfg.threadId !== DEFAULT_FEEDBACK_THREAD_ID) process.exit(20)

const queued = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 10,
    message_thread_id: 2,
    text: '#правка тест',
    chat: { id: -1005674518406, is_forum: true },
    from: { id: 7, username: 'ivan' },
  },
}, fetchImpl)
if (!queued.body.queued || queued.body.issue !== 99) {
  console.error(queued)
  process.exit(21)
}
const ack = calls.find((c) => c.url.includes('sendMessage') && String(c.body).includes('принято'))
if (!ack) process.exit(22)
const ackBody = JSON.parse(ack.body)
if (ackBody.message_thread_id !== 2 || ackBody.reply_to_message_id !== 10) {
  console.error('ack missing thread', ackBody)
  process.exit(23)
}

const wrongTopic = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 14,
    message_thread_id: 99,
    text: '#правка другой топик',
    chat: { id: -1005674518406, is_forum: true },
    from: { id: 7 },
  },
}, fetchImpl)
if (!wrongTopic.body.ignored || wrongTopic.body.reason !== 'thread') process.exit(24)

const noTopic = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 15,
    text: '#правка без топика',
    chat: { id: -1005674518406, is_forum: true },
    from: { id: 7 },
  },
}, fetchImpl)
if (!noTopic.body.ignored || noTopic.body.reason !== 'thread') process.exit(25)

const denied = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 11,
    message_thread_id: 2,
    text: '#правка хак',
    chat: { id: -1005674518406 },
    from: { id: 999 },
  },
}, fetchImpl)
if (!denied.body.denied) process.exit(26)

const go = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 12,
    message_thread_id: 2,
    text: '/go',
    chat: { id: -1005674518406 },
    from: { id: 7 },
  },
}, fetchImpl)
if (!go.body.launched || go.body.via !== 'automation') {
  console.error(go, calls.slice(-5))
  process.exit(27)
}
const goAck = [...calls].reverse().find((c) => c.url.includes('sendMessage') && String(c.body).includes('взято в работу'))
if (!goAck || JSON.parse(goAck.body).message_thread_id !== 2) process.exit(28)

const wrongChat = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 13,
    message_thread_id: 2,
    text: '/go',
    chat: { id: -999 },
    from: { id: 7 },
  },
}, fetchImpl)
if (!wrongChat.body.ignored) process.exit(29)

// Default thread filter rejects other topics; V2 can override thread.
const wrongTopicDefault = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 20,
    message_thread_id: 7,
    text: '#правка другой',
    chat: { id: -1005674518406 },
    from: { id: 7 },
  },
}, fetchImpl)
if (!wrongTopicDefault.body.ignored || wrongTopicDefault.body.reason !== 'thread') process.exit(30)

process.env.TELEGRAM_FEEDBACK_THREAD_ID_V2 = '7'
process.env.TELEGRAM_FEEDBACK_CHAT_ID_V2 = '-1005674518406'
const v2Cfg = getFeedbackConfig()
if (v2Cfg.threadId !== '7') process.exit(31)
const otherTopic = await handleTelegramFeedbackUpdate(v2Cfg, {
  message: {
    message_id: 21,
    message_thread_id: 7,
    text: '#правка другой',
    chat: { id: -1005674518406 },
    from: { id: 7 },
  },
}, fetchImpl)
if (!otherTopic.body.queued) process.exit(32)
const otherAck = [...calls].reverse().find((c) => String(c.body || '').includes('принято (#99)') && String(c.body).includes('"message_thread_id":7'))
if (!otherAck) {
  console.error('expected thread echo for V2 override', calls.filter((c) => String(c.url).includes('sendMessage')).slice(-3))
  process.exit(33)
}

console.log('handler:ok')
})().catch((err) => { console.error(err); process.exit(1) })
`)
  assert.match(out, /handler:ok/)
}

// --- ALLOWED=* any chat member; /go still admin-only ---
{
  const out = runTs(`
;(async () => {
process.env.TELEGRAM_FEEDBACK_BOT_TOKEN = 'tok'
process.env.TELEGRAM_FEEDBACK_ALLOWED_USER_IDS = '*'
process.env.TELEGRAM_FEEDBACK_ADMIN_USER_IDS = '*'  // must NOT grant /go to everyone
delete process.env.TELEGRAM_FEEDBACK_CHAT_ID_V2
delete process.env.TELEGRAM_FEEDBACK_THREAD_ID_V2
process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET = 'whsec'
process.env.FEEDBACK_GITHUB_TOKEN = 'gh'
process.env.FEEDBACK_LAUNCH_TARGET = 'automation'
process.env.FEEDBACK_CURSOR_AUTOMATION_URL = 'https://example.test/hook'
delete process.env.FEEDBACK_CLOUD_AGENT_API_KEY

const { getFeedbackConfig } = await import('./server/feedback/config.ts')
const { handleTelegramFeedbackUpdate } = await import('./server/feedback/handler.ts')

const cfgStarAdmin = getFeedbackConfig()
if (!cfgStarAdmin.enabled || !cfgStarAdmin.allowedUserIds.has('*')) process.exit(40)
if (cfgStarAdmin.adminUserIds.has('*')) process.exit(40)
// ADMIN=* falls back to default Ivan id
if (!cfgStarAdmin.adminUserIds.has('122525134')) process.exit(41)

process.env.TELEGRAM_FEEDBACK_ADMIN_USER_IDS = '7'
const cfg = getFeedbackConfig()
if (cfg.adminUserIds.has('*') || !cfg.adminUserIds.has('7')) process.exit(41)

const calls = []
const fetchImpl = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || 'GET', body: init.body })
  const u = String(url)
  if (u.includes('/labels/sink-feedback')) {
    return new Response(JSON.stringify({ name: 'sink-feedback' }), { status: 200 })
  }
  if (u.includes('/issues') && (init.method || 'GET') === 'POST') {
    const parsed = JSON.parse(String(init.body || '{}'))
    return new Response(JSON.stringify({ number: 50, title: parsed.title, body: parsed.body, html_url: 'https://gh/50', state: 'open' }), { status: 201 })
  }
  if (u.includes('/issues') && (init.method || 'GET') === 'GET') {
    return new Response(JSON.stringify([{ number: 50, title: 'feedback: x', body: 'x', html_url: 'https://gh/50', state: 'open' }]), { status: 200 })
  }
  if (u.includes('api.telegram.org') || u.includes('example.test/hook')) {
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  return new Response('nope', { status: 404 })
}

const member = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 30,
    message_thread_id: 2,
    text: '#правка от участника',
    chat: { id: -1005674518406, is_forum: true },
    from: { id: 424242, username: 'friend' },
  },
}, fetchImpl)
if (!member.body.queued) {
  console.error(member)
  process.exit(42)
}

const nonAdminGo = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 31,
    message_thread_id: 2,
    text: '/go',
    chat: { id: -1005674518406 },
    from: { id: 424242 },
  },
}, fetchImpl)
if (!nonAdminGo.body.denied || nonAdminGo.body.reason !== 'admin') {
  console.error(nonAdminGo)
  process.exit(43)
}

const adminGo = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 32,
    message_thread_id: 2,
    text: '/go',
    chat: { id: -1005674518406 },
    from: { id: 7 },
  },
}, fetchImpl)
if (!adminGo.body.launched) {
  console.error(adminGo)
  process.exit(44)
}

// Seed an open lock + test issue numbers; /unlock must close them.
const openIssues = [
  { number: 27, title: 'sink-feedback-lock', body: 'locked_at: 2026-01-01T00:00:00.000Z', html_url: 'https://gh/27', state: 'open' },
  { number: 25, title: 'feedback: тест', body: 'x', html_url: 'https://gh/25', state: 'open' },
  { number: 30, title: 'feedback: real', body: 'real', html_url: 'https://gh/30', state: 'open' },
]
const closed = new Set()
const unlockFetch = async (url, init = {}) => {
  const u = String(url)
  const method = init.method || 'GET'
  if (u.includes('/issues') && method === 'GET') {
    return new Response(JSON.stringify(openIssues.filter((i) => !closed.has(i.number))), { status: 200 })
  }
  if (method === 'PATCH' && u.includes('/issues/')) {
    const n = Number(u.split('/').pop())
    const body = JSON.parse(String(init.body || '{}'))
    if (body.state === 'closed') closed.add(n)
    return new Response(JSON.stringify({ number: n, state: 'closed' }), { status: 200 })
  }
  if (u.includes('api.telegram.org')) {
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  return new Response('nope', { status: 404 })
}
const unlocked = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 33,
    message_thread_id: 2,
    text: '/unlock',
    chat: { id: -1005674518406 },
    from: { id: 7 },
  },
}, unlockFetch)
const closedList = unlocked.body.closed || []
if (!unlocked.body.unlocked || !closedList.includes(27) || !closedList.includes(25)) {
  console.error(unlocked, Array.from(closed))
  process.exit(45)
}
// /unlock also one-shot closes known resolved leftovers (incl. #30, #36).
if (!closedList.includes(30) || !closed.has(30)) {
  console.error('expected one-shot close of leftover #30', unlocked)
  process.exit(46)
}

// Inbox launch posts a wake comment on the draft PR.
process.env.FEEDBACK_LAUNCH_TARGET = 'inbox'
process.env.FEEDBACK_INBOX_PR = '32'
delete process.env.FEEDBACK_CURSOR_AUTOMATION_URL
const inboxCfg = getFeedbackConfig()
if (inboxCfg.launchTarget !== 'inbox' || inboxCfg.inboxPrNumber !== 32) process.exit(47)
const inboxCalls = []
const inboxFetch = async (url, init = {}) => {
  inboxCalls.push({ url: String(url), method: init.method || 'GET', body: init.body })
  const u = String(url)
  const method = init.method || 'GET'
  if (u.includes('/labels/')) {
    return new Response(JSON.stringify({ name: 'sink-feedback' }), { status: 200 })
  }
  if (u.includes('/issues') && method === 'GET') {
    return new Response(JSON.stringify([
      { number: 30, title: 'feedback: real', body: 'x', html_url: 'https://gh/30', state: 'open' },
    ]), { status: 200 })
  }
  if (u.includes('/issues') && method === 'POST' && !u.includes('/comments')) {
    return new Response(JSON.stringify({ number: 99, title: 'sink-feedback-lock', body: 'x', html_url: 'https://gh/99', state: 'open' }), { status: 201 })
  }
  if (u.includes('/issues/32/comments') && method === 'POST') {
    return new Response(JSON.stringify({ id: 1 }), { status: 201 })
  }
  if (u.includes('api.telegram.org')) {
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  return new Response('nope', { status: 404 })
}
const inboxGo = await handleTelegramFeedbackUpdate(inboxCfg, {
  message: {
    message_id: 40,
    message_thread_id: 2,
    text: '/go',
    chat: { id: -1005674518406 },
    from: { id: 7 },
  },
}, inboxFetch)
if (!inboxGo.body.launched || inboxGo.body.via !== 'inbox') {
  console.error(inboxGo, inboxCalls.slice(-5))
  process.exit(48)
}
const wake = inboxCalls.find((c) => String(c.url).includes('/issues/32/comments'))
if (!wake || String(wake.body) !== JSON.stringify({ body: '/go queue=30 lock=#99' })) {
  console.error('bad wake comment', wake)
  process.exit(49)
}
const inboxAck = [...inboxCalls].reverse().find((c) => String(c.body || '').includes('передано в чат проекта'))
if (!inboxAck) process.exit(50)

// Inbox wake 403 must close the lock (no hanging sink-feedback-lock).
const failCalls = []
const failFetch = async (url, init = {}) => {
  failCalls.push({ url: String(url), method: init.method || 'GET', body: init.body })
  const u = String(url)
  const method = init.method || 'GET'
  if (u.includes('/labels/')) {
    return new Response(JSON.stringify({ name: 'sink-feedback' }), { status: 200 })
  }
  if (u.includes('/issues') && method === 'GET') {
    return new Response(JSON.stringify([
      { number: 30, title: 'feedback: real', body: 'x', html_url: 'https://gh/30', state: 'open' },
    ]), { status: 200 })
  }
  if (u.includes('/issues') && method === 'POST' && !u.includes('/comments')) {
    return new Response(JSON.stringify({ number: 101, title: 'sink-feedback-lock', body: 'x', html_url: 'https://gh/101', state: 'open' }), { status: 201 })
  }
  if (u.includes('/issues/32/comments') && method === 'POST') {
    return new Response(JSON.stringify({ message: 'Resource not accessible by personal access token' }), { status: 403 })
  }
  if (u.includes('/issues/101') && method === 'PATCH') {
    return new Response(JSON.stringify({ number: 101, state: 'closed' }), { status: 200 })
  }
  if (u.includes('api.telegram.org')) {
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  return new Response('nope', { status: 404 })
}
const failGo = await handleTelegramFeedbackUpdate(inboxCfg, {
  message: {
    message_id: 41,
    message_thread_id: 2,
    text: '/go',
    chat: { id: -1005674518406 },
    from: { id: 7 },
  },
}, failFetch)
if (failGo.body.ok || !String(failGo.body.error || '').includes('403')) {
  console.error('expected launch 403', failGo)
  process.exit(51)
}
const closedLock = failCalls.find((c) => String(c.url).includes('/issues/101') && c.method === 'PATCH')
if (!closedLock || !String(closedLock.body || '').includes('"state":"closed"')) {
  console.error('lock not closed after failed wake', failCalls.slice(-8))
  process.exit(52)
}

console.log('allow-star:ok')
})().catch((err) => { console.error(err); process.exit(1) })
`)
  assert.match(out, /allow-star:ok/)
}

// --- health route mounts without secrets ---
{
  const out = runTs(`
;(async () => {
delete process.env.TELEGRAM_FEEDBACK_BOT_TOKEN
delete process.env.FEEDBACK_GITHUB_TOKEN
delete process.env.TELEGRAM_FEEDBACK_THREAD_ID_V2
delete process.env.TELEGRAM_FEEDBACK_CHAT_ID_V2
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
if (json.threadFilter !== '2') process.exit(2)
if (json.chatHint?.suffix !== '8406' || !json.chatHint?.looksLikeGroup) process.exit(3)
console.log('health:ok')
})().catch((err) => { console.error(err); process.exit(1) })
`)
  assert.match(out, /health:ok/)
}

// --- security: webhook secret required; rate limit ignores spoofed XFF ---
{
  const out = runTs(`
;(async () => {
process.env.TELEGRAM_FEEDBACK_BOT_TOKEN = 'tok'
process.env.TELEGRAM_FEEDBACK_ALLOWED_USER_IDS = '*'
process.env.TELEGRAM_FEEDBACK_ADMIN_USER_IDS = '7'
process.env.FEEDBACK_GITHUB_TOKEN = 'gh'
delete process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET
delete process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET_V2
delete process.env.TELEGRAM_FEEDBACK_CHAT_ID_V2
delete process.env.TELEGRAM_FEEDBACK_THREAD_ID_V2

const { getFeedbackConfig } = await import('./server/feedback/config.ts')
const { createApp } = await import('./server/app.ts')
const { clientKey } = await import('./server/rateLimit.ts')

const cfg = getFeedbackConfig()
if (cfg.enabled) process.exit(50)

const spoof = clientKey({
  ip: '10.0.0.5',
  headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.5' },
})
if (spoof !== '10.0.0.5') {
  console.error('clientKey trusted XFF', spoof)
  process.exit(51)
}

const app = createApp()
const server = app.listen(0)
await new Promise((r) => server.once('listening', r))
const { port } = server.address()

const noSecret = await fetch('http://127.0.0.1:' + port + '/api/telegram/feedback', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ message: { message_id: 1, text: '/status', chat: { id: -100 }, from: { id: 7 } } }),
})
if (noSecret.status !== 503) {
  console.error('expected 503 without webhook secret', noSecret.status, await noSecret.text())
  process.exit(52)
}

process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET = 'whsec'
delete process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET_V2
const badHeader = await fetch('http://127.0.0.1:' + port + '/api/telegram/feedback', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Telegram-Bot-Api-Secret-Token': 'wrong',
  },
  body: JSON.stringify({}),
})
if (badHeader.status !== 401) {
  console.error('expected 401', badHeader.status, await badHeader.text())
  process.exit(53)
}

const okAuthEmpty = await fetch('http://127.0.0.1:' + port + '/api/telegram/feedback', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Telegram-Bot-Api-Secret-Token': 'whsec',
  },
  body: JSON.stringify({}),
})
const okJson = await okAuthEmpty.json()
if (okAuthEmpty.status !== 200 || !okJson.ignored) {
  console.error('expected ignored update', okAuthEmpty.status, okJson)
  process.exit(54)
}

// V2 wins over the legacy name when both are set.
process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET_V2 = 'whsec-v2'
const stillLegacy = await fetch('http://127.0.0.1:' + port + '/api/telegram/feedback', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Telegram-Bot-Api-Secret-Token': 'whsec',
  },
  body: JSON.stringify({}),
})
if (stillLegacy.status !== 401) {
  console.error('expected 401 for legacy when V2 set', stillLegacy.status, await stillLegacy.text())
  process.exit(55)
}
const okV2 = await fetch('http://127.0.0.1:' + port + '/api/telegram/feedback', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Telegram-Bot-Api-Secret-Token': 'whsec-v2',
  },
  body: JSON.stringify({}),
})
const okV2Json = await okV2.json()
if (okV2.status !== 200 || !okV2Json.ignored) {
  console.error('expected V2 auth', okV2.status, okV2Json)
  process.exit(56)
}

await new Promise((r) => server.close(r))
console.log('security:ok')
})().catch((err) => { console.error(err); process.exit(1) })
`)
  assert.match(out, /security:ok/)
}

// --- edit report: parse + publish (edit vs send) + HTTP endpoint ---
{
  const out = runTs(`
;(async () => {
process.env.TELEGRAM_FEEDBACK_BOT_TOKEN = 'tok'
process.env.TELEGRAM_FEEDBACK_ALLOWED_USER_IDS = '*'
process.env.TELEGRAM_FEEDBACK_ADMIN_USER_IDS = '7'
process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET = 'whsec'
process.env.FEEDBACK_GITHUB_TOKEN = 'gh'
delete process.env.TELEGRAM_FEEDBACK_CHAT_ID_V2
delete process.env.TELEGRAM_FEEDBACK_THREAD_ID_V2

const {
  parseReportCommand,
  formatEditReportMessage,
  publishFeedbackReport,
} = await import('./server/feedback/report.ts')
const { parseStatusMessageBody, buildStatusMessageBody } = await import('./server/feedback/githubQueue.ts')
const { getFeedbackConfig, DEFAULT_FEEDBACK_CHAT_ID } = await import('./server/feedback/config.ts')
const { createApp } = await import('./server/app.ts')

if (parseReportCommand('/report hello') !== 'hello') process.exit(70)
if (parseReportCommand('/report@Bot\\nline') !== 'line') process.exit(71)
if (parseReportCommand('/report') != null) process.exit(72)
if (parseReportCommand('report x') != null) process.exit(73)
const formatted = formatEditReportMessage('починили seek')
if (!formatted.includes('Правки') || !formatted.includes('починили seek')) process.exit(74)

const statusBody = buildStatusMessageBody({
  messageId: 42,
  chatId: DEFAULT_FEEDBACK_CHAT_ID,
  threadId: 2,
  text: 'hi',
})
const parsedStatus = parseStatusMessageBody(statusBody)
if (parsedStatus.messageId !== 42 || parsedStatus.threadId !== '2') process.exit(75)

const cfg = getFeedbackConfig()
let statusIssue = {
  number: 77,
  title: 'sink-feedback-status',
  body: buildStatusMessageBody({
    messageId: 42,
    chatId: cfg.chatId,
    threadId: 2,
    text: 'old',
  }),
  state: 'open',
  html_url: 'https://gh/77',
}

const calls = []
const fetchImpl = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || 'GET', body: init.body })
  const u = String(url)
  const method = init.method || 'GET'
  if (u.includes('/labels/')) {
    return new Response(JSON.stringify({ name: 'sink-feedback' }), { status: 200 })
  }
  if (u.includes('/issues') && method === 'GET' && !/\\/issues\\/\\d+/.test(u)) {
    return new Response(JSON.stringify([statusIssue]), { status: 200 })
  }
  if (method === 'PATCH' && u.includes('/issues/77')) {
    const body = JSON.parse(String(init.body || '{}'))
    statusIssue = { ...statusIssue, body: body.body || statusIssue.body, state: body.state || statusIssue.state }
    return new Response(JSON.stringify(statusIssue), { status: 200 })
  }
  if (u.includes('editMessageText')) {
    return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200 })
  }
  if (u.includes('sendMessage')) {
    return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), { status: 200 })
  }
  return new Response('nope', { status: 404 })
}

const edited = await publishFeedbackReport(cfg, 'починили seek', fetchImpl)
if (!edited.ok || edited.mode !== 'edited' || edited.messageId !== 42) {
  console.error('expected edit', edited, calls.slice(-4))
  process.exit(76)
}
const editCall = calls.find((c) => c.url.includes('editMessageText'))
if (!editCall || !String(editCall.body).includes('починили seek')) process.exit(77)

// Force send path: edit fails, no usable message.
statusIssue = {
  number: 77,
  title: 'sink-feedback-status',
  body: '<!-- sink-feedback-status -->\\ntelegram_message_id: 42\\n',
  state: 'open',
  html_url: 'https://gh/77',
}
const sendCalls = []
const sendFetch = async (url, init = {}) => {
  sendCalls.push({ url: String(url), method: init.method || 'GET', body: init.body })
  const u = String(url)
  const method = init.method || 'GET'
  if (u.includes('/labels/')) {
    return new Response(JSON.stringify({ name: 'sink-feedback' }), { status: 200 })
  }
  if (u.includes('/issues') && method === 'GET' && !/\\/issues\\/\\d+/.test(u)) {
    return new Response(JSON.stringify([statusIssue]), { status: 200 })
  }
  if (method === 'PATCH' && u.includes('/issues/77')) {
    const body = JSON.parse(String(init.body || '{}'))
    statusIssue = { ...statusIssue, body: body.body || statusIssue.body }
    return new Response(JSON.stringify(statusIssue), { status: 200 })
  }
  if (u.includes('editMessageText')) {
    return new Response(JSON.stringify({ ok: false, description: 'message to edit not found' }), { status: 400 })
  }
  if (u.includes('sendMessage')) {
    const parsed = JSON.parse(String(init.body || '{}'))
    if (parsed.message_thread_id !== 2) {
      return new Response('missing thread', { status: 500 })
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), { status: 200 })
  }
  return new Response('nope', { status: 404 })
}
const sent = await publishFeedbackReport(cfg, 'новый статус', sendFetch)
if (!sent.ok || sent.mode !== 'sent' || sent.messageId !== 99) {
  console.error('expected send', sent, sendCalls.slice(-6))
  process.exit(78)
}
if (!String(statusIssue.body).includes('telegram_message_id: 99')) {
  console.error('status issue not updated', statusIssue.body)
  process.exit(79)
}

const app = createApp()
const server = app.listen(0)
await new Promise((r) => server.once('listening', r))
const { port } = server.address()

// Endpoint auth + happy path uses real publish against mocked… skip live telegram;
// just verify 401/400/503 wiring with secrets present and empty text.
const unauthorized = await fetch('http://127.0.0.1:' + port + '/api/telegram/feedback/report', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'x' }),
})
if (unauthorized.status !== 401) {
  console.error('expected 401', unauthorized.status, await unauthorized.text())
  process.exit(80)
}
const badBody = await fetch('http://127.0.0.1:' + port + '/api/telegram/feedback/report', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: 'Bearer whsec',
  },
  body: JSON.stringify({}),
})
if (badBody.status !== 400) {
  console.error('expected 400', badBody.status, await badBody.text())
  process.exit(81)
}

const { resolveTrustedReportComment, parseCommentId } = await import('./server/feedback/reportAuth.ts')
if (parseCommentId('99') !== 99 || parseCommentId(12.7) !== 12) process.exit(82)

const trustedFetch = async (url) => {
  const u = String(url)
  if (u.includes('/issues/comments/555')) {
    return new Response(JSON.stringify({
      id: 555,
      body: '/report починили pause',
      author_association: 'OWNER',
      user: { login: 'ivan' },
      issue_url: 'https://api.github.com/repos/jdemchenko/sink/issues/32',
      html_url: 'https://github.com/jdemchenko/sink/pull/32#issuecomment-555',
    }), { status: 200 })
  }
  if (u.includes('/issues/comments/556')) {
    return new Response(JSON.stringify({
      id: 556,
      body: '/report nope',
      author_association: 'NONE',
      user: { login: 'random' },
      issue_url: 'https://api.github.com/repos/jdemchenko/sink/issues/32',
    }), { status: 200 })
  }
  return new Response('missing', { status: 404 })
}
const okComment = await resolveTrustedReportComment(cfg, 555, trustedFetch)
if (!okComment.ok || okComment.text !== 'починили pause') {
  console.error('trusted comment', okComment)
  process.exit(83)
}
const badAssoc = await resolveTrustedReportComment(cfg, 556, trustedFetch)
if (badAssoc.ok || badAssoc.status !== 403) {
  console.error('expected 403 assoc', badAssoc)
  process.exit(84)
}

await new Promise((r) => server.close(r))
console.log('report:ok')
})().catch((err) => { console.error(err); process.exit(1) })
`)
  assert.match(out, /report:ok/)
}

// --- /done closes queue issues; last-merge body + status line ---
{
  const out = runTs(`
;(async () => {
process.env.TELEGRAM_FEEDBACK_BOT_TOKEN = 'tok'
process.env.TELEGRAM_FEEDBACK_ALLOWED_USER_IDS = '*'
process.env.TELEGRAM_FEEDBACK_ADMIN_USER_IDS = '7'
process.env.TELEGRAM_FEEDBACK_WEBHOOK_SECRET = 'whsec'
process.env.FEEDBACK_GITHUB_TOKEN = 'gh'
delete process.env.TELEGRAM_FEEDBACK_CHAT_ID_V2
delete process.env.TELEGRAM_FEEDBACK_THREAD_ID_V2

const { getFeedbackConfig } = await import('./server/feedback/config.ts')
const { handleTelegramFeedbackUpdate } = await import('./server/feedback/handler.ts')
const { buildLastMergeBody, parseLastMergeBody } = await import('./server/feedback/githubQueue.ts')

const body = buildLastMergeBody({
  prNumber: 16,
  prUrl: 'https://github.com/jdemchenko/sink/pull/16',
  mergeSha: 'bd3631695d5f8ce52744cd690983e19eaf387cc3',
  mergedAt: '2026-12-07T15:21:31Z',
})
const parsed = parseLastMergeBody(body)
if (parsed.prNumber !== 16 || !parsed.prUrl.includes('/16') || !parsed.mergeSha.startsWith('bd36316')) process.exit(90)

const calls = []
const fetchImpl = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || 'GET', body: init.body })
  const u = String(url)
  const method = init.method || 'GET'
  if (u.includes('/issues/37/comments') && method === 'POST') {
    return new Response(JSON.stringify({ id: 1 }), { status: 201 })
  }
  if (u.includes('/issues/37') && method === 'PATCH') {
    return new Response(JSON.stringify({ number: 37, state: 'closed' }), { status: 200 })
  }
  if (u.includes('api.telegram.org')) {
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  return new Response('nope', { status: 404 })
}
const cfg = getFeedbackConfig()
const done = await handleTelegramFeedbackUpdate(cfg, {
  message: {
    message_id: 9,
    message_thread_id: 2,
    text: '/done 37',
    chat: { id: -1005674518406 },
    from: { id: 7 },
  },
}, fetchImpl)
if (!done.body.done || !done.body.closed?.includes(37)) {
  console.error(done, calls.slice(-6))
  process.exit(91)
}
const commented = calls.some((c) => c.url.includes('/issues/37/comments') && c.method === 'POST')
const closed = calls.some((c) => c.url.includes('/issues/37') && c.method === 'PATCH' && String(c.body || '').includes('"state":"closed"'))
if (!commented || !closed) {
  console.error('missing comment/close', calls)
  process.exit(92)
}
console.log('done:ok')
})().catch((err) => { console.error(err); process.exit(1) })
`)
  assert.match(out, /done:ok/)
}

console.log('all feedback bridge tests passed')
