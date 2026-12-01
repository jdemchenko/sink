import { sql } from './db.ts'
import type { ImportJob } from './types.ts'

const jobs = new Map<string, ImportJob>()

/** Drop finished/failed jobs after this TTL; running jobs use a longer grace. */
const JOB_TTL_MS = 30 * 60 * 1000
const JOB_RUNNING_TTL_MS = 2 * 60 * 60 * 1000
const MAX_JOBS = 200

function jobAgeMs(job: ImportJob): number {
  const stamp = job.finishedAt || job.updatedAt || job.createdAt
  return Date.now() - new Date(stamp).getTime()
}

function isTerminal(job: ImportJob): boolean {
  return job.status === 'succeeded' || job.status === 'failed'
}

function parsePayload(value: ImportJob | string): ImportJob | null {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as ImportJob
    } catch {
      return null
    }
  }
  return value ?? null
}

async function persist(job: ImportJob): Promise<void> {
  jobs.set(job.id, job)
  await sql(
    `insert into import_jobs (id, payload, updated_at)
     values ($1, $2::jsonb, now())
     on conflict (id) do update set
       payload = excluded.payload,
       updated_at = now()`,
    [job.id, JSON.stringify(job)],
  )
}

export async function pruneJobs(): Promise<void> {
  for (const [id, job] of jobs) {
    const ttl = isTerminal(job) ? JOB_TTL_MS : JOB_RUNNING_TTL_MS
    if (jobAgeMs(job) > ttl) jobs.delete(id)
  }
  if (jobs.size > MAX_JOBS) {
    const ordered = [...jobs.entries()].sort((a, b) =>
      (a[1].updatedAt || a[1].createdAt).localeCompare(b[1].updatedAt || b[1].createdAt),
    )
    const excess = jobs.size - MAX_JOBS
    for (let i = 0; i < excess; i++) {
      const id = ordered[i]?.[0]
      if (id) jobs.delete(id)
    }
  }
  // Best-effort DB cleanup of old terminal jobs
  try {
    await sql(`delete from import_jobs where updated_at < now() - interval '2 hours'`)
  } catch {
    /* local / cold start */
  }
}

export async function createJob(
  partial: Omit<ImportJob, 'updatedAt' | 'tracks' | 'processed' | 'matched' | 'unmatched'> & {
    tracks?: ImportJob['tracks']
  },
): Promise<ImportJob> {
  await pruneJobs()
  const job: ImportJob = {
    ...partial,
    processed: 0,
    matched: 0,
    unmatched: 0,
    tracks: partial.tracks || [],
    updatedAt: partial.createdAt,
  }
  await persist(job)
  return job
}

export async function getJob(id: string): Promise<ImportJob | undefined> {
  await pruneJobs()
  const cached = jobs.get(id)
  if (cached) return cached
  const rows = await sql<{ payload: ImportJob | string }>(
    `select payload from import_jobs where id = $1`,
    [id],
  )
  const job = rows[0] ? parsePayload(rows[0].payload) : null
  if (!job) return undefined
  jobs.set(job.id, job)
  return job
}

export async function updateJob(id: string, patch: Partial<ImportJob>): Promise<ImportJob | undefined> {
  const job = (await getJob(id)) || jobs.get(id)
  if (!job) return undefined
  Object.assign(job, patch, { updatedAt: new Date().toISOString() })
  await persist(job)
  return job
}

export async function listJobs(): Promise<ImportJob[]> {
  await pruneJobs()
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

setInterval(() => {
  void pruneJobs()
}, 60_000).unref?.()
