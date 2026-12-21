export interface RateLimitDecision {
  allowed: boolean
  retryAfterSeconds: number
}

export interface UserRateLimiter {
  consume(userId: string): RateLimitDecision
}

/**
 * Synchronous per-user sliding-window rate limiter.
 * Because checking and recording run without any `await` in between,
 * concurrent requests arriving in the same tick cannot race past the cap.
 */
export function createUserRateLimiter(options?: {
  maxRequests?: number
  windowMs?: number
  now?: () => number
}): UserRateLimiter {
  const maxRequests = options?.maxRequests ?? 5
  const windowMs = options?.windowMs ?? 10_000
  const nowFn = options?.now ?? (() => Date.now())
  const buckets = new Map<string, number[]>()

  return {
    consume(userId: string): RateLimitDecision {
      const now = nowFn()
      const cutoff = now - windowMs
      const existing = buckets.get(userId) ?? []
      const active = existing.filter((ts) => ts > cutoff)

      if (active.length >= maxRequests) {
        buckets.set(userId, active)
        const oldestActive = active[0]
        const retryAfterMs = Math.max(1000, oldestActive + windowMs - now)
        return {
          allowed: false,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        }
      }

      active.push(now)
      buckets.set(userId, active)
      return { allowed: true, retryAfterSeconds: 0 }
    },
  }
}
