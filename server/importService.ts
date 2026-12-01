import { randomBytes } from 'node:crypto'
import { createJob, getJob, updateJob } from './jobs.ts'
import { matchTrackToYoutube } from './match.ts'
import { parseSourceUrl, resolveSourceUrl } from './parseUrl.ts'
import { enrichSpotifyTracks, fetchSpotifyCollection } from './spotify.ts'
import type { ImportJob, MatchedTrack, SourceTrack } from './types.ts'
import { fetchYandexTrack } from './yandex.ts'
import { fetchYoutubePlaylist, fetchYoutubeVideo } from './youtube.ts'

const BATCH = 8
/** Hard cap so one public import cannot exhaust match/search budget. */
const MAX_TRACKS = 1000

function jobId() {
  return `job-${Date.now().toString(36)}-${randomBytes(12).toString('hex')}`
}

function playlistId() {
  return `pl-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
}

async function loadSourceTracks(url: string): Promise<{
  platform: ImportJob['platform']
  title: string
  tracks: SourceTrack[]
  sourceUrl: string
  truncatedFrom?: number
  embedCapped?: boolean
}> {
  const resolved = await resolveSourceUrl(url)
  const parsed = parseSourceUrl(resolved)
  if (parsed.platform === 'spotify') {
    const data = await fetchSpotifyCollection(parsed.kind, parsed.id)
    return {
      platform: 'spotify',
      title: data.title,
      tracks: data.tracks,
      sourceUrl: parsed.url,
      truncatedFrom: data.truncatedFrom,
      embedCapped: data.embedCapped,
    }
  }
  if (parsed.platform === 'yandex') {
    const data = await fetchYandexTrack(parsed.albumId, parsed.trackId)
    return { platform: 'yandex', title: data.title, tracks: data.tracks, sourceUrl: parsed.url }
  }
  if (parsed.kind === 'video') {
    const data = await fetchYoutubeVideo(parsed.id)
    return { platform: 'youtube', title: data.title, tracks: data.tracks, sourceUrl: parsed.url }
  }
  const data = await fetchYoutubePlaylist(parsed.id)
  return { platform: 'youtube', title: data.title, tracks: data.tracks, sourceUrl: parsed.url }
}

/** Public job view — never leak pending source rows to the client. */
export function publicJob(job: ImportJob): ImportJob {
  const { pendingSourceTracks: _pending, cursor: _cursor, ...rest } = job
  return rest
}

/**
 * Prepare import: fetch source track list, create playlist shell, return immediately
 * so the client can poll/step and play matches as they arrive.
 */
export async function startImport(input: {
  url: string
  playlistName?: string
}): Promise<ImportJob> {
  const url = input.url.trim()
  parseSourceUrl(await resolveSourceUrl(url))

  const createdAt = new Date().toISOString()
  const id = jobId()
  await createJob({
    id,
    status: 'queued',
    platform: 'spotify',
    sourceUrl: url,
    playlistName: input.playlistName?.trim() || '',
    createdAt,
    message: 'Читаем ссылку…',
    total: 0,
  })

  try {
    await updateJob(id, { status: 'running', message: 'Загружаем треки…' })
    const source = await loadSourceTracks(url)
    const title = input.playlistName?.trim() || source.title || 'Импорт'
    const plId = playlistId()
    const knownTotal = source.truncatedFrom || source.tracks.length
    const truncated = source.tracks.length > MAX_TRACKS || (source.truncatedFrom != null && source.truncatedFrom > MAX_TRACKS)
    const tracks = source.tracks.slice(0, MAX_TRACKS)

    let message: string
    if (tracks.length === 0) {
      message = 'В ссылке нет треков.'
    } else if (source.embedCapped) {
      message = `Spotify в превью отдал ${tracks.length} треков (полный список недоступен). Можно слушать по мере появления.`
    } else if (truncated) {
      message = `В плейлисте ${knownTotal} треков — берём первые ${tracks.length}. Можно слушать по мере появления.`
    } else {
      message = `Найдено треков: ${tracks.length}. Можно слушать по мере появления.`
    }

    const updated = await updateJob(id, {
      platform: source.platform,
      playlistName: title,
      playlistId: plId,
      total: tracks.length,
      processed: 0,
      matched: 0,
      unmatched: 0,
      tracks: [],
      pendingSourceTracks: tracks,
      cursor: 0,
      message,
      status: tracks.length === 0 ? 'succeeded' : 'running',
      finishedAt: tracks.length === 0 ? new Date().toISOString() : undefined,
    })

    return publicJob(updated || (await getJob(id))!)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Не удалось прочитать ссылку.'
    await updateJob(id, {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      error: message,
      message,
    })
    const failed = await getJob(id)
    return publicJob(failed!)
  }
}

/** Match the next batch of pending tracks. Safe to call repeatedly from the client. */
export async function stepImport(jobId: string): Promise<ImportJob> {
  const job = await getJob(jobId)
  if (!job) throw new Error('Задача не найдена')
  if (job.status === 'succeeded' || job.status === 'failed') return publicJob(job)

  const pending = job.pendingSourceTracks || []
  const cursor = job.cursor || 0
  if (pending.length === 0 || cursor >= pending.length) {
    const done = await updateJob(jobId, {
      status: 'succeeded',
      finishedAt: new Date().toISOString(),
      pendingSourceTracks: [],
      cursor: pending.length,
      message: `Готово: ${job.matched} на YouTube, ${job.unmatched} без совпадения.`,
    })
    return publicJob(done || job)
  }

  const batch = pending.slice(cursor, cursor + BATCH)
  const enrichedBatch =
    job.platform === 'spotify' ? await enrichSpotifyTracks(batch) : batch
  // Keep enriched metadata on pending rows for later steps / retries.
  if (job.platform === 'spotify') {
    for (let i = 0; i < enrichedBatch.length; i++) {
      pending[cursor + i] = enrichedBatch[i]
    }
  }

  const matchedBatch: MatchedTrack[] = []
  for (const track of enrichedBatch) {
    const result = await matchTrackToYoutube(track, job.platform)
    matchedBatch.push(result)
    if (job.platform !== 'youtube') await sleep(80)
  }

  const all = [...job.tracks, ...matchedBatch]
  const matched = all.filter((t) => t.matchStatus === 'matched').length
  const unmatched = all.filter((t) => t.matchStatus !== 'matched').length
  const nextCursor = cursor + batch.length
  const finished = nextCursor >= pending.length

  const updated = await updateJob(jobId, {
    tracks: all,
    processed: nextCursor,
    matched,
    unmatched,
    cursor: nextCursor,
    pendingSourceTracks: finished ? [] : pending,
    status: finished ? 'succeeded' : 'running',
    finishedAt: finished ? new Date().toISOString() : undefined,
    message: finished
      ? `Готово: ${matched} на YouTube, ${unmatched} без совпадения.`
      : `Обработано ${nextCursor}/${pending.length} · найдено ${matched} · можно слушать`,
  })

  return publicJob(updated || (await getJob(jobId))!)
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

export async function getImportJob(id: string) {
  const job = await getJob(id)
  return job ? publicJob(job) : undefined
}
