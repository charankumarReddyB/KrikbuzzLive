import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { SupabaseConfig } from '../supabase.js'
import { AppError, type CachedCommentary, type CommentaryStore, type StoredBall } from '../types.js'

interface CommentaryRow {
  delivery_key: string
  match_id: string
  commentary: string
  source: 'ai' | 'template'
  created_at: string
}

export function buildDeliveryKey(ball: Pick<
  StoredBall,
  'matchId' | 'innings' | 'over' | 'ball' | 'batter' | 'bowler' | 'runs' | 'extras' | 'extraType' | 'isWicket'
>): string {
  return [
    ball.matchId,
    ball.innings,
    ball.over,
    ball.ball,
    ball.batter,
    ball.bowler,
    ball.runs,
    ball.extras,
    ball.extraType ?? 'legal',
    ball.isWicket ? 'W' : 'ok',
  ].join('|')
}

function mapRow(row: CommentaryRow): CachedCommentary {
  return {
    deliveryKey: row.delivery_key,
    matchId: row.match_id,
    commentary: row.commentary,
    source: row.source,
    createdAt: row.created_at,
  }
}

export function createSupabaseCommentaryStore(config: SupabaseConfig): CommentaryStore {
  const adminClient: SupabaseClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })

  return {
    async getByKey(deliveryKey: string): Promise<CachedCommentary | null> {
      const { data, error } = await adminClient
        .from('ball_commentary')
        .select('*')
        .eq('delivery_key', deliveryKey)
        .maybeSingle<CommentaryRow>()

      if (error) {
        console.error('Failed to read cached commentary:', error.message)
        throw new AppError(500, 'Failed to read commentary cache.')
      }

      return data ? mapRow(data) : null
    },

    async save(entry: Omit<CachedCommentary, 'createdAt'>): Promise<void> {
      const { error } = await adminClient.from('ball_commentary').upsert(
        {
          delivery_key: entry.deliveryKey,
          match_id: entry.matchId,
          commentary: entry.commentary,
          source: entry.source,
        },
        { onConflict: 'delivery_key' },
      )

      if (error) {
        console.error('Failed to save commentary cache:', error.message)
        throw new AppError(500, 'Failed to save commentary cache.')
      }
    },

    async countAiToday(matchId: string, sinceIso: string): Promise<number> {
      const { count, error } = await adminClient
        .from('ball_commentary')
        .select('delivery_key', { count: 'exact', head: true })
        .eq('match_id', matchId)
        .eq('source', 'ai')
        .gte('created_at', sinceIso)

      if (error) {
        console.error('Failed to count daily AI commentary:', error.message)
        return 0
      }

      return count ?? 0
    },

    async countCached(matchId: string): Promise<number> {
      const { count, error } = await adminClient
        .from('ball_commentary')
        .select('delivery_key', { count: 'exact', head: true })
        .eq('match_id', matchId)
        .eq('source', 'ai')

      if (error) {
        console.error('Failed to count cached commentary:', error.message)
        return 0
      }

      return count ?? 0
    },
  }
}

export function createInMemoryCommentaryStore(seed: CachedCommentary[] = []): CommentaryStore {
  const map = new Map<string, CachedCommentary>()
  for (const item of seed) {
    map.set(item.deliveryKey, item)
  }

  return {
    async getByKey(deliveryKey: string): Promise<CachedCommentary | null> {
      return map.get(deliveryKey) ?? null
    },

    async save(entry: Omit<CachedCommentary, 'createdAt'>): Promise<void> {
      if (!map.has(entry.deliveryKey)) {
        map.set(entry.deliveryKey, { ...entry, createdAt: new Date().toISOString() })
      }
    },

    async countAiToday(matchId: string, sinceIso: string): Promise<number> {
      let total = 0
      for (const item of map.values()) {
        if (item.matchId === matchId && item.source === 'ai' && item.createdAt >= sinceIso) {
          total += 1
        }
      }
      return total
    },

    async countCached(matchId: string): Promise<number> {
      let total = 0
      for (const item of map.values()) {
        if (item.matchId === matchId && item.source === 'ai') {
          total += 1
        }
      }
      return total
    },
  }
}
