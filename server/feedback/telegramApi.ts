type FetchLike = typeof fetch

export type TelegramApiResult = {
  ok: boolean
  status: number
  messageId?: number | null
  description?: string | null
}

async function readTelegramResult(res: Response): Promise<TelegramApiResult> {
  const status = res.status
  const json = (await res.json().catch(() => null)) as {
    ok?: boolean
    description?: string
    result?: { message_id?: number }
  } | null
  const messageId =
    json?.result?.message_id != null && Number.isFinite(Number(json.result.message_id))
      ? Number(json.result.message_id)
      : null
  return {
    ok: Boolean(res.ok && json?.ok !== false),
    status,
    messageId,
    description: json?.description || null,
  }
}

export async function telegramSendMessage(
  botToken: string,
  input: {
    chatId: number | string
    text: string
    replyToMessageId?: number | string
    /** Forum topic id — required for replies to land in the topic, not General. */
    messageThreadId?: number | string | null
  },
  fetchImpl: FetchLike = fetch,
): Promise<TelegramApiResult> {
  const body: Record<string, unknown> = {
    chat_id: input.chatId,
    text: input.text,
    disable_web_page_preview: true,
  }
  if (input.replyToMessageId != null) {
    body.reply_to_message_id = Number(input.replyToMessageId)
  }
  if (input.messageThreadId != null && input.messageThreadId !== '') {
    body.message_thread_id = Number(input.messageThreadId)
  }
  const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readTelegramResult(res)
}

/** Overwrite an existing bot message (sticky status). */
export async function telegramEditMessageText(
  botToken: string,
  input: {
    chatId: number | string
    messageId: number | string
    text: string
  },
  fetchImpl: FetchLike = fetch,
): Promise<TelegramApiResult> {
  const body: Record<string, unknown> = {
    chat_id: input.chatId,
    message_id: Number(input.messageId),
    text: input.text,
    disable_web_page_preview: true,
  }
  const res = await fetchImpl(
    `https://api.telegram.org/bot${botToken}/editMessageText`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  )
  return readTelegramResult(res)
}
