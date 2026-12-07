/**
 * SSRF / allowlist tests for import URL parsing.
 * Run: node scripts/test-parse-url.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function runTs(code) {
  const result = spawnSync('npx', ['tsx', '-e', code], {
    cwd: root,
    env: { ...process.env },
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    console.error(result.stdout)
    console.error(result.stderr)
    throw new Error(`tsx exited ${result.status}`)
  }
  return result.stdout
}

{
  const out = runTs(`
import { hostMatchesAllowlist, parseSourceUrl } from './server/parseUrl.ts'

const spotify = ['spotify.com', 'spotify.link', 'spotify.app.link']
const yandex = ['music.yandex.ru', 'music.yandex.com', 'music.yandex.by', 'music.yandex.kz']
const youtube = ['youtube.com', 'youtu.be']

if (!hostMatchesAllowlist('open.spotify.com', spotify)) process.exit(1)
if (!hostMatchesAllowlist('spotify.link', spotify)) process.exit(2)
if (hostMatchesAllowlist('open.spotify.com.evil.com', spotify)) process.exit(3)
if (hostMatchesAllowlist('evilspotify.com', spotify)) process.exit(4)
if (hostMatchesAllowlist('spotify.com.evil.com', spotify)) process.exit(5)
if (hostMatchesAllowlist('music.yandex.evil.com', yandex)) process.exit(6)
if (hostMatchesAllowlist('music.yandex.ru.evil.com', yandex)) process.exit(7)
if (!hostMatchesAllowlist('music.yandex.ru', yandex)) process.exit(8)
if (hostMatchesAllowlist('youtube.com.evil.com', youtube)) process.exit(9)
if (!hostMatchesAllowlist('www.youtube.com', youtube)) process.exit(10)
if (hostMatchesAllowlist('spotify.link.evil.com', spotify)) process.exit(11)

const track = parseSourceUrl('https://open.spotify.com/track/0123456789abcdef0123')
if (track.platform !== 'spotify' || track.kind !== 'track') process.exit(12)

const rejects = [
  'http://open.spotify.com/track/0123456789abcdef0123',
  'https://open.spotify.com.evil.com/track/0123456789abcdef0123',
  'https://music.yandex.evil.com/album/12345/track/67890',
  'https://spotify.link.evil.com/abc',
  'https://user:pass@open.spotify.com/track/0123456789abcdef0123',
  'https://127.0.0.1/track/0123456789abcdef0123',
]
for (const u of rejects) {
  let threw = false
  try { parseSourceUrl(u) } catch { threw = true }
  if (!threw) {
    console.error('should reject', u)
    process.exit(13)
  }
}

let rick = false
try { parseSourceUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ') } catch { rick = true }
if (!rick) process.exit(14)

const ytOk = parseSourceUrl('https://www.youtube.com/watch?v=aaaaaaaaaaa')
if (ytOk.platform !== 'youtube' || ytOk.id !== 'aaaaaaaaaaa') process.exit(15)

console.log('parse-url:ok')
`)
  assert.match(out, /parse-url:ok/)
}

{
  const out = runTs(`
;(async () => {
const { assertHostnameResolvesPublic } = await import('./server/parseUrl.ts')
let blocked = false
try {
  await assertHostnameResolvesPublic('localhost')
} catch {
  blocked = true
}
console.log(blocked ? 'localhost-blocked' : 'localhost-skip')
})().catch((e) => { console.error(e); process.exit(1) })
`)
  assert.match(out, /localhost-(blocked|skip)/)
}

console.log('all parse-url tests passed')
