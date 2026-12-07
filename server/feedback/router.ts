import type { Express, Request, Response } from 'express'
import { getFeedbackConfig } from './config.ts'
import {
  handleTelegramFeedbackUpdate,
  verifyWebhookSecret,
  type TelegramUpdate,
} from './handler.ts'
import { idHint } from './parse.ts'
import { allowRequest, clientKey } from '../rateLimit.ts'

function feedbackRateKey(req: Request, update: TelegramUpdate): string {
  const chatId = update.message?.chat?.id
  const userId = update.message?.from?.id
  if (chatId != null && userId != null) {
    return `tg-feedback:${chatId}:${userId}`
  }
  // Fallback: platform-resolved IP (via Express trust proxy), not raw XFF.
  return `tg-feedback:${clientKey(req)}`
}

export function mountFeedbackRoutes(app: Express): void {
  app.get('/api/telegram/feedback/health', (_req, res) => {
    const cfg = getFeedbackConfig()
    res.json({
      ok: true,
      enabled: cfg.enabled,
      launchConfigured: Boolean(
        cfg.launchTarget === 'inbox'
          ? cfg.githubToken && cfg.inboxPrNumber
          : cfg.automationUrl || cfg.cloudAgentApiKey,
      ),
      launchTarget: cfg.launchTarget,
      inboxPr: cfg.inboxPrNumber,
      prefix: cfg.feedbackPrefix,
      queueLabel: cfg.queueLabel,
      threadFilter: cfg.threadId,
      threadHint: idHint(cfg.threadId),
      chatHint: idHint(cfg.chatId),
      allowedAnyMember: cfg.allowedUserIds.has('*'),
      adminConfigured: cfg.adminUserIds.size > 0,
      botTokenConfigured: Boolean(cfg.botToken),
      githubTokenConfigured: Boolean(cfg.githubToken),
      webhookSecretConfigured: Boolean(cfg.webhookSecret),
    })
  })

  app.post('/api/telegram/feedback', async (req: Request, res: Response) => {
    const cfg = getFeedbackConfig()
    if (!cfg.webhookSecret) {
      res.status(503).json({
        ok: false,
        error: 'Telegram feedback webhook secret is not configured',
      })
      return
    }

    const secretHeader = req.header('x-telegram-bot-api-secret-token')
    if (!verifyWebhookSecret(secretHeader, cfg.webhookSecret)) {
      res.status(401).json({ ok: false, error: 'unauthorized' })
      return
    }

    const update = (req.body || {}) as TelegramUpdate
    const key = feedbackRateKey(req, update)
    if (!allowRequest(key, 120, 60_000)) {
      res.status(429).json({ ok: false, error: 'rate limited' })
      return
    }

    const result = await handleTelegramFeedbackUpdate(cfg, update)
    res.status(result.status).json(result.body)
  })
}
