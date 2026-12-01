import { createHash, createHmac } from 'node:crypto'
import { verifyTelegramLogin } from '../server/telegramAuth.ts'

const botToken = process.env.TELEGRAM_BOT_TOKEN || '123456:ABC-DEF'
process.env.TELEGRAM_BOT_TOKEN = botToken
process.env.TELEGRAM_BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || 'sink_test_bot'

const fields = {
  id: 42,
  first_name: 'Ivan',
  username: 'ivan',
  auth_date: Math.floor(Date.now() / 1000),
}
const dataCheckString = Object.keys(fields)
  .sort()
  .map((k) => `${k}=${fields[k as keyof typeof fields]}`)
  .join('\n')
const secret = createHash('sha256').update(botToken).digest()
const hash = createHmac('sha256', secret).update(dataCheckString).digest('hex')

const ok = verifyTelegramLogin({ ...fields, hash })
console.log('valid', ok.ok, ok.ok ? ok.user.first_name : ok.error)

const staleFields = { id: 42, first_name: 'Ivan', username: 'ivan', auth_date: 1 }
const staleCheck = Object.keys(staleFields)
  .sort()
  .map((k) => `${k}=${staleFields[k as keyof typeof staleFields]}`)
  .join('\n')
const staleHash = createHmac('sha256', secret).update(staleCheck).digest('hex')
const stale = verifyTelegramLogin({ ...staleFields, hash: staleHash })
console.log('stale', stale.ok, stale.ok ? 'bad' : stale.error)
