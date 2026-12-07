type FetchLike = typeof fetch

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
): Promise<{ ok: boolean; status: number }> {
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
  return { ok: res.ok, status: res.status }
}
