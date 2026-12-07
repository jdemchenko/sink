type Bucket = { count: number; resetAt: number }

const buckets = new Map<string, Bucket>()

/** Simple fixed-window rate limit. Returns true if the request is allowed. */
export function allowRequest(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now()
  const existing = buckets.get(key)
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return true
  }
  if (existing.count >= limit) return false
  existing.count += 1
  return true
}

/**
 * Client identity for rate limits. Uses Express `req.ip` only (honors
 * `trust proxy` set by the platform). Never reads raw `X-Forwarded-For`
 * from the request — that header is client-spoofable.
 */
export function clientKey(req: { ip?: string }): string {
  const ip = typeof req.ip === 'string' ? req.ip.trim() : ''
  return ip || 'unknown'
}

/** Periodic cleanup so the map does not grow forever in long-lived processes. */
setInterval(() => {
  const now = Date.now()
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key)
  }
}, 60_000).unref?.()
