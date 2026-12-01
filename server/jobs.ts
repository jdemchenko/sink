import type { ImportJob } from './types.ts'

const jobs = new Map<string, ImportJob>()

export function createJob(partial: Omit<ImportJob, 'updatedAt' | 'tracks' | 'processed' | 'matched' | 'unmatched'> & {
  tracks?: ImportJob['tracks']
}): ImportJob {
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
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
