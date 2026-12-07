import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getAuthConfig } from './config.ts'
import { getImportJob, startImport, stepImport } from './importService.ts'
import { LyricsUpstreamError, lookupLyrics } from './lyrics.ts'
import { parseSourceUrl, resolveSourceUrl } from './parseUrl.ts'
import { allowRequest, clientKey } from './rateLimit.ts'
import {
  clearSessionCookie,
  createSessionToken,
  readSession,
  setSessionCookie,
} from './session.ts'
import { verifyTelegramLogin } from './telegramAuth.ts'
import {
  getLibrary,
  getUser,
  mergeGuestLibrary,
  publicUser,
  saveLibrary,
  upsertUser,
} from './userStore.ts'
import { mountFeedbackRoutes } from './feedback/router.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const rootDir = path.resolve(__dirname, '..')
export const isProd = process.env.NODE_ENV === 'production'

export function createApp() {
  const app = express()
  // Behind Cursor / reverse proxies so secure cookies and client IP work.
  app.set('trust proxy', 1)

  if (isProd) {
    // Same-origin SPA: no cross-origin API. Reflecting arbitrary Origin+credentials is unsafe.
    app.use(
      cors({
        origin: false,
        credentials: false,
      }),
    )
  } else {
    app.use(
      cors({
        origin: true,
        credentials: true,
      }),
    )
  }
  app.use(cookieParser())
  app.use(express.json({ limit: '2mb' }))

  app.get('/api/health', (_req, res) => {
    const cfg = getAuthConfig()
    res.json({
      ok: true,
      service: 'sink',
      phase: 'E-public-progressive',
      telegramConfigured: cfg.configured,
      sessionReady: cfg.sessionReady,
    })
  })

  mountFeedbackRoutes(app)

  app.get('/api/auth/config', (_req, res) => {
    const cfg = getAuthConfig()
    res.json({
      ok: true,
      configured: cfg.configured,
      botUsername: cfg.botUsername,
      message: null,
    })
  })

  app.get('/api/auth/me', async (req, res) => {
    const session = readSession(req)
    if (!session) {
      res.json({ ok: true, user: null })
      return
    }
    const user = await getUser(session.telegramId)
    if (!user) {
      clearSessionCookie(res)
      res.json({ ok: true, user: null })
      return
    }
    res.json({ ok: true, user: publicUser(user) })
  })

  app.post('/api/auth/telegram', async (req, res) => {
    const cfg = getAuthConfig()
    if (!cfg.sessionReady) {
      res.status(503).json({
        ok: false,
        error: 'Вход временно недоступен: на сервере не задан SESSION_SECRET.',
      })
      return
    }
    const verified = verifyTelegramLogin((req.body || {}) as Record<string, unknown>)
    if (!verified.ok) {
      res.status(401).json({ ok: false, error: verified.error })
      return
    }
    const { user: tg } = verified
    const stored = await upsertUser({
      telegramId: tg.id,
      firstName: tg.first_name || 'Telegram',
      lastName: tg.last_name,
      username: tg.username,
      photoUrl: tg.photo_url,
    })
    const token = createSessionToken(stored.telegramId)
    setSessionCookie(res, token)
    const library = await getLibrary(stored.telegramId)
    res.json({
      ok: true,
      user: publicUser(stored),
      library: { playlists: library.playlists, tracks: library.tracks },
    })
  })

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res)
    res.json({ ok: true })
  })

  app.get('/api/library/server', async (req, res) => {
    const session = readSession(req)
    if (!session) {
      res.status(401).json({ ok: false, error: 'Нужен вход через Telegram.' })
      return
    }
    const library = await getLibrary(session.telegramId)
    res.json({ ok: true, library: { playlists: library.playlists, tracks: library.tracks } })
  })

  app.put('/api/library/server', async (req, res) => {
    const session = readSession(req)
    if (!session) {
      res.status(401).json({ ok: false, error: 'Нужен вход через Telegram.' })
      return
    }
    const playlists = Array.isArray(req.body?.playlists) ? req.body.playlists : []
    const tracks = req.body?.tracks && typeof req.body.tracks === 'object' ? req.body.tracks : {}
    const library = await saveLibrary(session.telegramId, { playlists, tracks })
    res.json({ ok: true, library: { playlists: library.playlists, tracks: library.tracks } })
  })

  app.post('/api/library/merge', async (req, res) => {
    const session = readSession(req)
    if (!session) {
      res.status(401).json({ ok: false, error: 'Нужен вход через Telegram.' })
      return
    }
    const playlists = Array.isArray(req.body?.playlists) ? req.body.playlists : []
    const tracks = req.body?.tracks && typeof req.body.tracks === 'object' ? req.body.tracks : {}
    const library = await mergeGuestLibrary(session.telegramId, { playlists, tracks })
    res.json({
      ok: true,
      library: { playlists: library.playlists, tracks: library.tracks },
      message: 'Локальная библиотека перенесена в аккаунт.',
    })
  })

  app.post('/api/import/validate', async (req, res) => {
    const key = `validate:${clientKey(req)}`
    if (!allowRequest(key, 60, 60_000)) {
      res.status(429).json({ ok: false, error: 'Слишком много запросов. Подожди минуту.' })
      return
    }
    try {
      const resolved = await resolveSourceUrl(String(req.body?.url || ''))
      const parsed = parseSourceUrl(resolved)
      res.json({ ok: true, parsed })
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Некорректная ссылка',
      })
    }
  })

  app.post('/api/import/url', async (req, res) => {
    const key = `import:${clientKey(req)}`
    // Public import is intentional (guest OK) but must not be unbounded.
    if (!allowRequest(key, 12, 60_000)) {
      res.status(429).json({
        ok: false,
        error: 'Слишком много импортов. Подожди минуту и попробуй снова.',
      })
      return
    }
    try {
      const url = String(req.body?.url || '')
      const playlistName = req.body?.playlistName ? String(req.body.playlistName) : undefined
      if (!url.trim()) {
        res.status(400).json({
          ok: false,
          error: 'Вставь ссылку Spotify, Яндекс Музыки или YouTube (трек или плейлист).',
        })
        return
      }
      const job = await startImport({ url, playlistName })
      res.json({ ok: true, job })
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка импорта',
      })
    }
  })

  app.get('/api/import/jobs/:id', async (req, res) => {
    const key = `job:${clientKey(req)}`
    if (!allowRequest(key, 120, 60_000)) {
      res.status(429).json({ ok: false, error: 'Слишком много запросов. Подожди минуту.' })
      return
    }
    const id = String(req.params.id || '')
    // Reject obviously guessable / short ids before Map lookup.
    if (!/^job-[a-z0-9]+-[a-f0-9]{16,}$/i.test(id)) {
      res.status(404).json({ ok: false, error: 'Задача не найдена' })
      return
    }
    const job = await getImportJob(id)
    if (!job) {
      res.status(404).json({ ok: false, error: 'Задача не найдена' })
      return
    }
    res.json({ ok: true, job })
  })

  /** Process next batch — client-driven so progress streams and serverless stays alive. */
  app.post('/api/import/jobs/:id/step', async (req, res) => {
    const key = `step:${clientKey(req)}`
    if (!allowRequest(key, 180, 60_000)) {
      res.status(429).json({ ok: false, error: 'Слишком много запросов. Подожди минуту.' })
      return
    }
    const id = String(req.params.id || '')
    if (!/^job-[a-z0-9]+-[a-f0-9]{16,}$/i.test(id)) {
      res.status(404).json({ ok: false, error: 'Задача не найдена' })
      return
    }
    try {
      const job = await stepImport(id)
      res.json({ ok: true, job })
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка шага импорта',
      })
    }
  })

  app.get('/api/lyrics', async (req, res) => {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true'
    const key = refresh ? `lyrics-refresh:${clientKey(req)}` : `lyrics:${clientKey(req)}`
    const limit = refresh ? 12 : 60
    if (!allowRequest(key, limit, 60_000)) {
      res.status(429).json({ ok: false, error: 'Слишком много запросов к словам. Подожди минуту.' })
      return
    }

    const title = typeof req.query.title === 'string' ? req.query.title.trim() : ''
    const artist = typeof req.query.artist === 'string' ? req.query.artist.trim() : ''
    const rawDuration = typeof req.query.duration === 'string' ? Number(req.query.duration) : NaN
    const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : undefined

    if (!title) {
      res.status(400).json({ ok: false, error: 'Не указано название трека.' })
      return
    }

    try {
      const result = await lookupLyrics({ artist, title, durationSec, refresh })
      res.setHeader('Cache-Control', 'private, max-age=300')
      res.json({ ok: true, ...result })
    } catch (err) {
      if (err instanceof LyricsUpstreamError) {
        if (err.retryAfterSec) res.setHeader('Retry-After', String(err.retryAfterSec))
        res.status(err.statusCode).json({ ok: false, error: err.message })
        return
      }
      res.status(503).json({ ok: false, error: 'Не удалось загрузить слова. Попробуй чуть позже.' })
    }
  })

  if (isProd) {
    const distDir = path.join(rootDir, 'dist')
    app.use(express.static(distDir, { index: false, maxAge: '1h' }))
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'))
    })
  }

  return app
}

const app = createApp()
export default app
