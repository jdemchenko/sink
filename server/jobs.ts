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

export function pruneJobs(): void {
  for (const [id, job] of jobs) {
    const ttl = isTerminal(job) ? JOB_TTL_MS : JOB_RUNNING_TTL_MS
    if (jobAgeMs(job) > ttl) jobs.delete(id)
  }
  if (jobs.size <= MAX_JOBS) return
  const ordered = [...jobs.entries()].sort((a, b) =>
    (a[1].updatedAt || a[1].createdAt).localeCompare(b[1].updatedAt || b[1].createdAt),
  )
  const excess = jobs.size - MAX_JOBS
  for (let i = 0; i < excess; i++) {
    const id = ordered[i]?.[0]
    if (id) jobs.delete(id)
  }
}

export function createJob(partial: Omit<ImportJob, 'updatedAt' | 'tracks' | 'processed' | 'matched' | 'unmatched'> & {
  tracks?: ImportJob['tracks']
}): ImportJob {
  pruneJobs()
  const job: ImportJob = {
    ...partial,
    processed: 0,
    matched: 0,
    unmatched: 0,
    tracks: partial.tracks || [],
    updatedAt: partial.createdAt,
  }
  jobs.set(job.id, job)
  return job
}

export function getJob(id: string): ImportJob | undefined {
  pruneJobs()
  return jobs.get(id)
}

export function updateJob(id: string, patch: Partial<ImportJob>): ImportJob | undefined {
  const job = jobs.get(id)
  if (!job) return undefined
  Object.assign(job, patch, { updatedAt: new Date().toISOString() })
  jobs.set(id, job)
  return job
}

export function listJobs(): ImportJob[] {
  pruneJobs()
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

setInterval(() => {
  pruneJobs()
}, 60_000).unref?.()
