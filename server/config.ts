import { randomBytes } from 'node:crypto'

export type AuthConfig = {
  configured: boolean
  botToken: string | null
  botUsername: string | null
  sessionSecret: string
  maxAuthAgeSec: number
  cookieName: string
  isProd: boolean
  /** False in production when SESSION_SECRET is missing — auth cookies must not be issued. */
  sessionReady: boolean
}

function readEnv(name: string): string | null {
  const v = process.env[name]
  if (!v || !String(v).trim()) return null
  return String(v).trim()
}

/** Public Login Widget username (not a secret). Overridable via TELEGRAM_BOT_USERNAME. */
const DEFAULT_BOT_USERNAME = 'SinkMusicTgBot'

/** Ephemeral local-only secret for a single process (never a fixed shipped credential). */
let localSessionSecret: string | null = null

function localDevSessionSecret(): string {
  if (!localSessionSecret) {
    localSessionSecret = randomBytes(32).toString('hex')
  }
  return localSessionSecret
}

let warnedMissingSessionSecret = false

export function getAuthConfig(): AuthConfig {
  const isProd = process.env.NODE_ENV === 'production'
  const botToken = readEnv('TELEGRAM_BOT_TOKEN')
  const botUsername =
    readEnv('TELEGRAM_BOT_USERNAME')?.replace(/^@/, '') || DEFAULT_BOT_USERNAME
  const configured = Boolean(botToken && botUsername)
  const fromEnv = readEnv('SESSION_SECRET')

  let sessionSecret = fromEnv
  let sessionReady = true

  if (!sessionSecret) {
    if (isProd) {
      // No hardcoded secret and no derivation from the bot token.
      sessionReady = false
      sessionSecret = ''
      if (!warnedMissingSessionSecret) {
        warnedMissingSessionSecret = true
        console.error(
          '[sink] SESSION_SECRET is required in production; Telegram sessions disabled until it is set.',
        )
      }
    } else {
      sessionSecret = localDevSessionSecret()
    }
  }

  return {
    configured,
    botToken,
    botUsername,
    sessionSecret,
    sessionReady,
    maxAuthAgeSec: Number(process.env.TELEGRAM_AUTH_MAX_AGE_SEC || 86400),
    cookieName: 'sink_session',
    isProd,
  }
}
