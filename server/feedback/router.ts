import type { Express, Request, Response } from 'express'
import { getFeedbackConfig } from './config.ts'
import {
  handleTelegramFeedbackUpdate,
  verifyWebhookSecret,
  type TelegramUpdate,
} from './handler.ts'
import { allowRequest, clientKey } from '../rateLimit.ts'

export function mountFeedbackRoutes(app: Express): void {
  app.get('/api/telegram/feedback/health', (_req, res) => {
    const cfg = getFeedbackConfig()
    res.json({
      ok: true,
      enabled: cfg.enabled,
      launchConfigured: Boolean(cfg.automationUrl || cfg.cloudAgentApiKey),
      prefix: cfg.feedbackPrefix,
      queueLabel: cfg.queueLabel,
      threadFilter: cfg.threadId,
    })
  })

  app.post('/api/telegram/feedback', async (req: Request, res: Response) => {
    const key = `tg-feedback:${clientKey(req)}`
    if (!allowRequest(key, 120, 60_000)) {
      res.status(429).json({ ok: false, error: 'rate limited' })
      return
    }

    const cfg = getFeedbackConfig()
    const secretHeader = req.header('x-telegram-bot-api-secret-token')
    if (!verifyWebhookSecret(secretHeader, cfg.webhookSecret)) {
      res.status(401).json({ ok: false, error: 'unauthorized' })
      return
    }

    const update = (req.body || {}) as TelegramUpdate
    const result = await handleTelegramFeedbackUpdate(cfg, update)
    res.status(result.status).json(result.body)
  })
}
