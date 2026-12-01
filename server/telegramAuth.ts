import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { getAuthConfig } from './config.ts'

export type TelegramLoginPayload = {
  id: number
  first_name?: string
  last_name?: string
  username?: string
  photo_url?: string
  auth_date: number
  hash: string
}

/**
 * Verify Telegram Login Widget payload.
 * @see https://core.telegram.org/widgets/login#checking-authorization
 */
export function verifyTelegramLogin(raw: Record<string, unknown>): {
  ok: true
  user: TelegramLoginPayload
} | {
  ok: false
  error: string
} {
  const cfg = getAuthConfig()
  if (!cfg.configured || !cfg.botToken) {
    return { ok: false, error: 'Вход через Telegram сейчас недоступен. Можно продолжить без входа.' }
  }

  const hash = typeof raw.hash === 'string' ? raw.hash : ''
  if (!/^[a-f0-9]{64}$/i.test(hash)) {
    return { ok: false, error: 'Нет подписи Telegram.' }
  }

  const id = Number(raw.id)
  const authDate = Number(raw.auth_date)
  if (!Number.isFinite(id) || id <= 0) return { ok: false, error: 'Некорректный пользователь Telegram.' }
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return { ok: false, error: 'Некорректная дата входа.' }
  }

  const now = Math.floor(Date.now() / 1000)
  if (authDate > now + 60) return { ok: false, error: 'Дата входа из будущего.' }
  if (now - authDate > cfg.maxAuthAgeSec) {
    return { ok: false, error: 'Сессия Telegram устарела. Войди ещё раз.' }
  }

  const fields: string[] = []
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'hash') continue
    if (value === undefined || value === null) continue
    fields.push(`${key}=${String(value)}`)
  }
  fields.sort()
  const dataCheckString = fields.join('\n')

  const secretKey = createHash('sha256').update(cfg.botToken).digest()
  const computed = createHmac('sha256', secretKey).update(dataCheckString).digest('hex')

  const a = Buffer.from(computed, 'hex')
  const b = Buffer.from(hash.toLowerCase(), 'hex')
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, error: 'Подпись Telegram не совпала.' }
  }

  return {
    ok: true,
    user: {
      id,
      first_name: typeof raw.first_name === 'string' ? raw.first_name : undefined,
      last_name: typeof raw.last_name === 'string' ? raw.last_name : undefined,
      username: typeof raw.username === 'string' ? raw.username : undefined,
      photo_url: typeof raw.photo_url === 'string' ? raw.photo_url : undefined,
      auth_date: authDate,
      hash,
    },
  }
}
