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

export function getAuthConfig(): AuthConfig {
  const botToken = readEnv('TELEGRAM_BOT_TOKEN')
  const botUsername = readEnv('TELEGRAM_BOT_USERNAME')?.replace(/^@/, '') || null
  const configured = Boolean(botToken && botUsername)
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
