export type AuthConfig = {
  configured: boolean
  botToken: string | null
  botUsername: string | null
  sessionSecret: string
  maxAuthAgeSec: number
  cookieName: string
  isProd: boolean
}

function readEnv(name: string): string | null {
  const v = process.env[name]
  if (!v || !String(v).trim()) return null
  return String(v).trim()
}

/** Public Login Widget username (not a secret). Overridable via TELEGRAM_BOT_USERNAME. */
const DEFAULT_BOT_USERNAME = 'SinkMusicTgBot'

export function getAuthConfig(): AuthConfig {
  const botToken = readEnv('TELEGRAM_BOT_TOKEN')
  const botUsername =
    readEnv('TELEGRAM_BOT_USERNAME')?.replace(/^@/, '') || DEFAULT_BOT_USERNAME
  const configured = Boolean(botToken && botUsername)
  // Prefer dedicated SESSION_SECRET in production. Fallback derives from bot
  // token so sessions still work when only Telegram secrets are bound.
  const sessionSecret =
    readEnv('SESSION_SECRET') ||
    (botToken ? `sink-session:${botToken}` : 'sink-dev-session-secret-not-for-prod')
  return {
    configured,
    botToken,
    botUsername,
    sessionSecret,
    maxAuthAgeSec: Number(process.env.TELEGRAM_AUTH_MAX_AGE_SEC || 86400),
    cookieName: 'sink_session',
    isProd: process.env.NODE_ENV === 'production',
  }
}
