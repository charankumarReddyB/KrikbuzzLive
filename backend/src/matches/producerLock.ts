import crypto from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Redis } from 'ioredis'
import type { SupabaseConfig } from '../supabase.js'

export interface ProducerLock {
  readonly kind: 'redis' | 'supabase' | 'memory'
  readonly ownerId: string
  acquireOrRenew(): Promise<boolean>
  release(): Promise<void>
}

const REDIS_RENEW_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
else
  return 0
end
`

const REDIS_RELEASE_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`

export function createRedisProducerLock(
  redis: Redis,
  matchId: string,
  ownerId: string = crypto.randomUUID(),
  ttlMs = 8000,
): ProducerLock {
  const key = `krikbuzz:sim-lock:${matchId}`

  return {
    kind: 'redis',
    ownerId,

    async acquireOrRenew(): Promise<boolean> {
      const acquired = await redis.set(key, ownerId, 'PX', ttlMs, 'NX')
      if (acquired === 'OK') return true
      const renewed = await redis.eval(REDIS_RENEW_LUA, 1, key, ownerId, String(ttlMs))
      return Number(renewed) === 1
    },

    async release(): Promise<void> {
      await redis.eval(REDIS_RELEASE_LUA, 1, key, ownerId).catch(() => 0)
    },
  }
}

export function createSupabaseProducerLock(
  config: SupabaseConfig,
  matchId: string,
  ownerId: string = crypto.randomUUID(),
  ttlMs = 10_000,
): ProducerLock {
  const adminClient: SupabaseClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  let missingTableFallback = false

  return {
    kind: 'supabase',
    ownerId,

    async acquireOrRenew(): Promise<boolean> {
      if (missingTableFallback) return true
      const { data, error } = await adminClient.rpc('acquire_simulator_lock', {
        p_match_id: matchId,
        p_owner_id: ownerId,
        p_ttl_ms: ttlMs,
      })

      if (error) {
        if (error.code === 'PGRST202' || /acquire_simulator_lock|does not exist/i.test(error.message)) {
          missingTableFallback = true
          console.warn('Supabase RPC acquire_simulator_lock not found; running single-instance without DB lease lock.')
          return true
        }
        console.warn('Supabase simulator lock error:', error.message)
        return false
      }

      return Boolean(data)
    },

    async release(): Promise<void> {
      if (missingTableFallback) return
      await adminClient
        .from('simulator_locks')
        .delete()
        .eq('match_id', matchId)
        .eq('owner_id', ownerId)
        .then(() => undefined, () => undefined)
    },
  }
}

export interface InMemoryLockState {
  leases: Map<string, { ownerId: string; expiresAt: number }>
}

export function createInMemoryLockState(): InMemoryLockState {
  return { leases: new Map() }
}

export function createInMemoryProducerLock(
  shared: InMemoryLockState,
  matchId: string,
  ownerId: string = crypto.randomUUID(),
  ttlMs = 8000,
  now: () => number = () => Date.now(),
): ProducerLock {
  return {
    kind: 'memory',
    ownerId,

    async acquireOrRenew(): Promise<boolean> {
      const t = now()
      const current = shared.leases.get(matchId)
      if (!current || current.expiresAt <= t || current.ownerId === ownerId) {
        shared.leases.set(matchId, { ownerId, expiresAt: t + ttlMs })
        return true
      }
      return false
    },

    async release(): Promise<void> {
      const current = shared.leases.get(matchId)
      if (current?.ownerId === ownerId) {
        shared.leases.delete(matchId)
      }
    },
  }
}
