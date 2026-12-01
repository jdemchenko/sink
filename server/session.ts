import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Request, Response } from 'express'
import { getAuthConfig } from './config.ts'

export type SessionPayload = {
  telegramId: number
  exp: number
}

const SESSION_TTL_SEC = 60 * 60 * 24 * 30 // 30 days

function b64url(buf: Buffer | string) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  return b.toString('base64url')
}

function sign(data: string, secret: string) {
  return createHmac('sha256', secret).update(data).digest('base64url')
}

export function createSessionToken(telegramId: number): string {
  const cfg = getAuthConfig()
  if (!cfg.sessionReady || !cfg.sessionSecret) {
    throw new Error('SESSION_SECRET не настроен.')
  }
  const payload: SessionPayload = {
    telegramId,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
  }
  const body = b64url(JSON.stringify(payload))
  const sig = sign(body, cfg.sessionSecret)
  return `${body}.${sig}`
}

export function parseSessionToken(token: string | undefined): SessionPayload | null {
  if (!token || !token.includes('.')) return null
  const cfg = getAuthConfig()
  if (!cfg.sessionReady || !cfg.sessionSecret) return null
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const expected = sign(body, cfg.sessionSecret)
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload
    if (!payload?.telegramId || !payload.exp) return null
    if (payload.exp < Math.floor(Date.now() / 1000)) return null
    return payload
  } catch {
    return null
  }
}

export function setSessionCookie(res: Response, token: string) {
  const cfg = getAuthConfig()
  res.cookie(cfg.cookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cfg.isProd,
    maxAge: SESSION_TTL_SEC * 1000,
    path: '/',
  })
}

export function clearSessionCookie(res: Response) {
  const cfg = getAuthConfig()
  res.clearCookie(cfg.cookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cfg.isProd,
    path: '/',
  })
}

export function readSession(req: Request): SessionPayload | null {
  const cfg = getAuthConfig()
  const token = (req as Request & { cookies?: Record<string, string> }).cookies?.[cfg.cookieName]
  return parseSessionToken(token)
}
