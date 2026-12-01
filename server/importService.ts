import { randomBytes } from 'node:crypto'
import { createJob, getJob, updateJob } from './jobs.ts'
import { matchTrackToYoutube } from './match.ts'
import { parseSourceUrl } from './parseUrl.ts'
import { fetchSpotifyCollection } from './spotify.ts'
import type { ImportJob, SourceTrack } from './types.ts'
import { fetchYandexTrack } from './yandex.ts'
import { fetchYoutubePlaylist } from './youtube.ts'

const BATCH = 10
/** Hard cap so one public import cannot exhaust match/search budget. */
const MAX_TRACKS = 200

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
}> {
  const parsed = parseSourceUrl(url)
  if (parsed.platform === 'spotify') {
    const data = await fetchSpotifyCollection(parsed.kind, parsed.id)
    return { platform: 'spotify', title: data.title, tracks: data.tracks, sourceUrl: parsed.url }
  }
  if (parsed.platform === 'yandex') {
    const data = await fetchYandexTrack(parsed.albumId, parsed.trackId)
    return { platform: 'yandex', title: data.title, tracks: data.tracks, sourceUrl: parsed.url }
  }
  const data = await fetchYoutubePlaylist(parsed.id)
  return { platform: 'youtube', title: data.title, tracks: data.tracks, sourceUrl: parsed.url }
}

/**
 * Run import to completion before returning.
 * Required on serverless hosts: fire-and-forget work is killed after the response,
 * and in-memory Maps do not survive across invocations.
 */
export async function startImport(input: {
  url: string
  playlistName?: string
}): Promise<ImportJob> {
  const url = input.url.trim()
  // Validate early (throws)
  parseSourceUrl(url)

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

  await runImport(id, url, input.playlistName?.trim() || '')
  const done = await getJob(id)
  if (!done) {
    throw new Error('Импорт не сохранился. Попробуй ещё раз.')
  }
  return done
}

async function runImport(id: string, url: string, playlistName: string) {
  try {
    await updateJob(id, { status: 'running', message: 'Загружаем треки…' })
    const source = await loadSourceTracks(url)
    const title = playlistName || source.title || 'Импорт'
    const plId = playlistId()
    const truncated = source.tracks.length > MAX_TRACKS
    const tracks = truncated ? source.tracks.slice(0, MAX_TRACKS) : source.tracks

    await updateJob(id, {
      platform: source.platform,
      playlistName: title,
      playlistId: plId,
      total: tracks.length,
      message: truncated
        ? `Найдено ${source.tracks.length} треков — берём первые ${MAX_TRACKS}. Ищем на YouTube…`
        : `Найдено треков: ${tracks.length}. Ищем на YouTube…`,
      sourceUrl: source.sourceUrl,
    })

    for (let i = 0; i < tracks.length; i += BATCH) {
      const batch = tracks.slice(i, i + BATCH)
      const matchedBatch = []
      for (const track of batch) {
        const result = await matchTrackToYoutube(track, source.platform)
        matchedBatch.push(result)
        // Polite delay only when we hit YouTube search (Spotify/Yandex)
        if (source.platform !== 'youtube') await sleep(120)
      }

      const job = await getJob(id)
      if (!job) return
      const all = [...job.tracks, ...matchedBatch]
      const matched = all.filter((t) => t.matchStatus === 'matched').length
      const unmatched = all.filter((t) => t.matchStatus !== 'matched').length
      const processed = all.length

      await updateJob(id, {
        tracks: all,
        processed,
        matched,
        unmatched,
        message: `Обработано ${processed}/${tracks.length} · найдено ${matched}`,
        status: 'running',
      })
    }

    const finalJob = await getJob(id)
    if (!finalJob) return
    await updateJob(id, {
      status: 'succeeded',
      finishedAt: new Date().toISOString(),
      message: `Готово: ${finalJob.matched} на YouTube, ${finalJob.unmatched} без совпадения.`,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Не удалось выполнить импорт.'
    await updateJob(id, {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      error: message,
      message,
    })
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

export function getImportJob(id: string) {
  return getJob(id)
}
