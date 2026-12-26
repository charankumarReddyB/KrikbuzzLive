export interface RateLimitDecision {
  allowed: boolean
  retryAfterSeconds: number
}

export interface UserRateLimiter {
  consume(key: string): RateLimitDecision
  reset?(key: string): void
  size?(): number
  cleanup?(): number
}

export interface RateLimiterOptions {
  maxRequests?: number
  windowMs?: number
  maxEntries?: number
  cleanupIntervalMs?: number
  now?: () => number
}

/**
 * Synchronous sliding-window rate limiter with bounded in-memory storage.
 * Expired keys are periodically evicted (and oldest entries capped at `maxEntries`)
 * so long-running processes cannot leak memory across distinct IPs or emails.
 */
export function createUserRateLimiter(options?: RateLimiterOptions): UserRateLimiter {
  const maxRequests = options?.maxRequests ?? 5
  const windowMs = options?.windowMs ?? 10_000
  const maxEntries = options?.maxEntries ?? 10_000
  const cleanupIntervalMs = options?.cleanupIntervalMs ?? Math.max(windowMs, 60_000)
  const nowFn = options?.now ?? (() => Date.now())
  const buckets = new Map<string, number[]>()
  let lastCleanupAt = nowFn()

  function evictExpired(now: number): number {
    const cutoff = now - windowMs
    let removed = 0
    for (const [key, timestamps] of buckets.entries()) {
      const latest = timestamps[timestamps.length - 1]
      if (latest === undefined || latest <= cutoff) {
        buckets.delete(key)
        removed += 1
      }
    }
    lastCleanupAt = now
    return removed
  }

  function touchKey(key: string, timestamps: number[]): void {
    // Re-inserting preserves insertion order as LRU so overflow drops oldest-seen keys first.
    buckets.delete(key)
    buckets.set(key, timestamps)
  }

  return {
    consume(key: string): RateLimitDecision {
      const now = nowFn()
      if (now - lastCleanupAt >= cleanupIntervalMs || buckets.size > maxEntries) {
        evictExpired(now)
      }

      const cutoff = now - windowMs
      const existing = buckets.get(key) ?? []
      const active = existing.filter((ts) => ts > cutoff)

      if (active.length >= maxRequests) {
        touchKey(key, active)
        const oldestActive = active[0]
        const retryAfterMs = Math.max(1000, oldestActive + windowMs - now)
        return {
          allowed: false,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        }
      }

      active.push(now)
      touchKey(key, active)

      while (buckets.size > maxEntries) {
        const oldestKey = buckets.keys().next().value
        if (oldestKey === undefined) break
        buckets.delete(oldestKey)
      }

      return { allowed: true, retryAfterSeconds: 0 }
    },

    reset(key: string): void {
      buckets.delete(key)
    },

    size(): number {
      return buckets.size
    },

    cleanup(): number {
      return evictExpired(nowFn())
    },
  }
}
