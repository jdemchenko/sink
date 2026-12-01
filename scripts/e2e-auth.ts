import { createHash, createHmac } from 'node:crypto'

const botToken = process.env.TELEGRAM_BOT_TOKEN || '123456:ABC-TEST'
const base = process.env.API_BASE || 'http://127.0.0.1:8787'

async function main() {
  const fields = {
    id: 99101,
    first_name: 'Тест',
    username: 'sink_test',
    photo_url: 'https://example.com/a.jpg',
    auth_date: Math.floor(Date.now() / 1000),
  }
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k as keyof typeof fields]}`)
    .join('\n')
  const hash = createHmac('sha256', createHash('sha256').update(botToken).digest())
    .update(dataCheckString)
    .digest('hex')

  const res = await fetch(`${base}/api/auth/telegram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...fields, hash }),
  })
  const setCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  const data = await res.json()
  console.log('login', res.status, data.ok, data.user?.displayName)
  const cookie = setCookie.map((c) => c.split(';')[0]).join('; ')
  console.log('cookie set', Boolean(cookie))

  const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } })
  console.log('me', await me.json())

  const merge = await fetch(`${base}/api/library/merge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      playlists: [
        {
          id: 'pl-guest',
          name: 'Гость',
          trackIds: ['t1'],
          createdAt: new Date().toISOString(),
        },
      ],
      tracks: { t1: { id: 't1', title: 'A', artist: 'B', durationSec: 10 } },
    }),
  })
  console.log('merge', await merge.json())

  const logout = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie } })
  console.log('logout', await logout.json())
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
