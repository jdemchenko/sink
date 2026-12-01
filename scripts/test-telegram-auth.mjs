import { createHash, createHmac } from 'node:crypto'
import { spawnSync } from 'node:child_process'

process.env.TELEGRAM_BOT_TOKEN = '123456:ABC-DEF'
process.env.TELEGRAM_BOT_USERNAME = 'sink_test_bot'

const result = spawnSync(
  'npx',
  [
    'tsx',
    '-e',
    `
import { createHash, createHmac } from 'node:crypto'
import { verifyTelegramLogin } from './server/telegramAuth.ts'
const botToken = process.env.TELEGRAM_BOT_TOKEN
const fields = { id: 42, first_name: 'Ivan', username: 'ivan', auth_date: Math.floor(Date.now()/1000) }
const dataCheckString = Object.keys(fields).sort().map((k) => k + '=' + fields[k]).join('\\n')
const secret = createHash('sha256').update(botToken).digest()
const hash = createHmac('sha256', secret).update(dataCheckString).digest('hex')
console.log(JSON.stringify(verifyTelegramLogin({ ...fields, hash })))
const staleFields = { id: 42, first_name: 'Ivan', username: 'ivan', auth_date: 1 }
const staleCheck = Object.keys(staleFields).sort().map((k) => k + '=' + staleFields[k]).join('\\n')
const staleHash = createHmac('sha256', secret).update(staleCheck).digest('hex')
console.log(JSON.stringify(verifyTelegramLogin({ ...staleFields, hash: staleHash })))
`,
  ],
  {
    cwd: new URL('..', import.meta.url).pathname,
    env: process.env,
    encoding: 'utf8',
  },
)
console.log(result.stdout)
console.error(result.stderr)
process.exit(result.status ?? 1)
