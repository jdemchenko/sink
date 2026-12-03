import type { LyricsLookupResult, LyricsLookupStatus } from './lyrics'
import type { ImportJobClient } from './types'

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text()
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(
      res.ok
        ? 'Сервер вернул неожиданный ответ. Обнови страницу и попробуй снова.'
        : 'Сервер импорта временно недоступен. Обнови страницу через минуту.',
    )
  }
}

export async function startImport(url: string, playlistName: string): Promise<ImportJobClient> {
  const res = await fetch('/api/import/url', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, playlistName }),
  })
  const data = await readJson(res)
  if (!res.ok || data.ok === false) {
    throw new Error(typeof data.error === 'string' ? data.error : 'Не удалось начать импорт')
  }
  return data.job as ImportJobClient
}

export async function fetchImportJob(id: string): Promise<ImportJobClient> {
  const res = await fetch(`/api/import/jobs/${id}`)
  const data = await readJson(res)
  if (!res.ok || data.ok === false) {
    throw new Error(typeof data.error === 'string' ? data.error : 'Задача не найдена')
  }
  return data.job as ImportJobClient
}

export async function stepImport(id: string): Promise<ImportJobClient> {
  const res = await fetch(`/api/import/jobs/${id}/step`, { method: 'POST' })
  const data = await readJson(res)
  if (!res.ok || data.ok === false) {
    throw new Error(typeof data.error === 'string' ? data.error : 'Не удалось продолжить импорт')
  }
  return data.job as ImportJobClient
}

export async function validateImportUrl(url: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch('/api/import/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  })
  let data: Record<string, unknown>
  try {
    data = await readJson(res)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Сервер недоступен' }
  }
  if (!res.ok || data.ok === false) {
    return { ok: false, error: typeof data.error === 'string' ? data.error : 'Некорректная ссылка' }
  }
  return { ok: true }
}

export async function fetchTrackLyrics(input: {
  artist: string
  title: string
  durationSec?: number
  refresh?: boolean
  signal?: AbortSignal
}): Promise<LyricsLookupResult> {
  const qs = new URLSearchParams()
  if (input.artist) qs.set('artist', input.artist)
  qs.set('title', input.title)
  if (input.durationSec && input.durationSec > 0) {
    qs.set('duration', String(Math.round(input.durationSec)))
  }
  if (input.refresh) qs.set('refresh', '1')

  const res = await fetch(`/api/lyrics?${qs.toString()}`, { signal: input.signal })
  const data = await readJson(res)
  if (!res.ok || data.ok === false) {
    throw new Error(
      typeof data.error === 'string' ? data.error : 'Не удалось загрузить слова. Попробуй позже.',
    )
  }

  const rawStatus = String(data.status || 'not_found')
  const status: LyricsLookupStatus =
    rawStatus === 'synced' ||
    rawStatus === 'plain' ||
    rawStatus === 'instrumental' ||
    rawStatus === 'not_found'
      ? rawStatus
      : 'not_found'

  return {
    status,
    syncedLyrics: typeof data.syncedLyrics === 'string' ? data.syncedLyrics : null,
    plainLyrics: typeof data.plainLyrics === 'string' ? data.plainLyrics : null,
    source: 'lrclib',
    matchedArtist: typeof data.matchedArtist === 'string' ? data.matchedArtist : undefined,
    matchedTitle: typeof data.matchedTitle === 'string' ? data.matchedTitle : undefined,
    matchedDurationSec:
      typeof data.matchedDurationSec === 'number' ? data.matchedDurationSec : undefined,
  }
}
