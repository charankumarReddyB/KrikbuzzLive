import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { SupabaseConfig } from '../supabase.js'
import { AppError, type BallStore, type DeliveryInput, type ExtraType, type StoredBall } from '../types.js'

export const DEFAULT_PAGE_SIZE = 1000

interface BallRow {
  seq: number
  match_id: string
  cycle: number
  innings: number
  over_number: number
  ball_in_over: number
  over_label: string
  ball_label: string
  runs: number
  extras: number
  extra_type: ExtraType | null
  is_legal: boolean
  is_wicket: boolean
  batter: string
  non_striker: string
  bowler: string
  dismissal: string | null
  commentary: string
  created_at: string
}

function mapRow(row: BallRow): StoredBall {
  return {
    seq: Number(row.seq),
    matchId: row.match_id,
    cycle: row.cycle,
    innings: row.innings,
    overNumber: row.over_number,
    ballInOver: row.ball_in_over,
    over: row.over_label,
    ball: row.ball_label,
    runs: row.runs,
    extras: row.extras,
    extraType: row.extra_type,
    isLegal: row.is_legal,
    isWicket: row.is_wicket,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    dismissal: row.dismissal,
    commentary: row.commentary,
    createdAt: row.created_at,
  }
}

async function fetchAllPages(
  fetchPage: (afterSeq: number, pageSize: number) => Promise<StoredBall[]>,
  startAfterSeq = 0,
  pageSize = DEFAULT_PAGE_SIZE,
): Promise<StoredBall[]> {
  const all: StoredBall[] = []
  let cursor = startAfterSeq

  while (true) {
    const page = await fetchPage(cursor, pageSize)
    if (page.length === 0) break

    for (const ball of page) {
      if (ball.seq > cursor) {
        all.push(ball)
        cursor = ball.seq
      }
    }

    if (page.length < pageSize) break
  }

  return all
}

export function createSupabaseBallStore(
  config: SupabaseConfig,
  pageSize = DEFAULT_PAGE_SIZE,
): BallStore {
  const adminClient: SupabaseClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })

  return {
    async getBallsSince(matchId: string, since: number): Promise<StoredBall[]> {
      return fetchAllPages(
        async (afterSeq, limit) => {
          const { data, error } = await adminClient
            .from('balls')
            .select('*')
            .eq('match_id', matchId)
            .gt('seq', afterSeq)
            .order('seq', { ascending: true })
            .limit(limit)

          if (error) {
            console.error('Failed to query balls since seq:', error.message)
            throw new AppError(500, 'Failed to fetch match deliveries.')
          }

          return (data as BallRow[]).map(mapRow)
        },
        since,
        pageSize,
      )
    },

    async getBallsForCycles(matchId: string, minCycle: number, afterSeq = 0): Promise<StoredBall[]> {
      return fetchAllPages(
        async (cursor, limit) => {
          const { data, error } = await adminClient
            .from('balls')
            .select('*')
            .eq('match_id', matchId)
            .gte('cycle', minCycle)
            .gt('seq', cursor)
            .order('seq', { ascending: true })
            .limit(limit)

          if (error) {
            console.error('Failed to query balls for cycles:', error.message)
            throw new AppError(500, 'Failed to fetch match deliveries.')
          }

          return (data as BallRow[]).map(mapRow)
        },
        afterSeq,
        pageSize,
      )
    },

    async getCurrentCycleBalls(matchId: string): Promise<{ cycle: number; lastSeq: number; balls: StoredBall[] }> {
      const { data: latest, error: latestError } = await adminClient
        .from('balls')
        .select('seq, cycle')
        .eq('match_id', matchId)
        .order('seq', { ascending: false })
        .limit(1)
        .maybeSingle<{ seq: number; cycle: number }>()

      if (latestError) {
        console.error('Failed to read latest ball metadata:', latestError.message)
        throw new AppError(500, 'Failed to load match state.')
      }

      if (!latest) {
        return { cycle: 1, lastSeq: 0, balls: [] }
      }

      // Paginate only the current cycle so the scoreboard is never cut off at 1000 rows.
      const balls = await fetchAllPages(
        async (cursor, limit) => {
          const { data, error } = await adminClient
            .from('balls')
            .select('*')
            .eq('match_id', matchId)
            .eq('cycle', latest.cycle)
            .gt('seq', cursor)
            .order('seq', { ascending: true })
            .limit(limit)

          if (error) {
            console.error('Failed to read current cycle balls:', error.message)
            throw new AppError(500, 'Failed to load match deliveries.')
          }

          return (data as BallRow[]).map(mapRow)
        },
        0,
        pageSize,
      )

      return {
        cycle: latest.cycle,
        lastSeq: Number(latest.seq),
        balls,
      }
    },

    async insertBall(input: DeliveryInput): Promise<StoredBall> {
      const { data, error } = await adminClient
        .from('balls')
        .insert({
          match_id: input.matchId,
          cycle: input.cycle,
          innings: input.innings,
          over_number: input.overNumber,
          ball_in_over: input.ballInOver,
          over_label: input.over,
          ball_label: input.ball,
          runs: input.runs,
          extras: input.extras,
          extra_type: input.extraType,
          is_legal: input.isLegal,
          is_wicket: input.isWicket,
          batter: input.batter,
          non_striker: input.nonStriker,
          bowler: input.bowler,
          dismissal: input.dismissal,
          commentary: input.commentary,
        })
        .select('*')
        .single<BallRow>()

      if (error || !data) {
        console.error('Failed to insert ball:', error?.message ?? 'No row returned')
        throw new AppError(500, 'Failed to store delivery.')
      }

      return mapRow(data)
    },

    async updateBallCommentary(seq: number, commentary: string): Promise<void> {
      const { error } = await adminClient
        .from('balls')
        .update({ commentary })
        .eq('seq', seq)

      if (error) {
        console.error(`Failed to update commentary for seq ${seq}:`, error.message)
        throw new AppError(500, 'Failed to save commentary.')
      }
    },

    async pruneOldCycles(matchId: string, minCycleToKeep: number): Promise<number> {
      if (minCycleToKeep <= 1) return 0
      const { count, error } = await adminClient
        .from('balls')
        .delete({ count: 'exact' })
        .eq('match_id', matchId)
        .lt('cycle', minCycleToKeep)

      if (error) {
        console.warn('Failed to prune old cycles:', error.message)
        return 0
      }
      return count ?? 0
    },
  }
}

export function createInMemoryBallStore(seed: StoredBall[] = [], maxRowsPerQuery?: number): BallStore {
  const rows: StoredBall[] = [...seed].sort((a, b) => a.seq - b.seq)
  let nextSeq = rows.reduce((max, b) => Math.max(max, b.seq), 0) + 1

  const cap = (items: StoredBall[]) =>
    maxRowsPerQuery && items.length > maxRowsPerQuery ? items.slice(0, maxRowsPerQuery) : items

  return {
    async getBallsSince(matchId: string, since: number): Promise<StoredBall[]> {
      return cap(
        rows.filter((b) => b.matchId === matchId && b.seq > since).sort((a, b) => a.seq - b.seq),
      )
    },

    async getBallsForCycles(matchId: string, minCycle: number, afterSeq = 0): Promise<StoredBall[]> {
      return cap(
        rows
          .filter((b) => b.matchId === matchId && b.cycle >= minCycle && b.seq > afterSeq)
          .sort((a, b) => a.seq - b.seq),
      )
    },

    async getCurrentCycleBalls(matchId: string): Promise<{ cycle: number; lastSeq: number; balls: StoredBall[] }> {
      const matchRows = rows.filter((b) => b.matchId === matchId).sort((a, b) => a.seq - b.seq)
      const latest = matchRows.at(-1)
      if (!latest) {
        return { cycle: 1, lastSeq: 0, balls: [] }
      }
      return {
        cycle: latest.cycle,
        lastSeq: latest.seq,
        balls: matchRows.filter((b) => b.cycle === latest.cycle),
      }
    },

    async insertBall(input: DeliveryInput): Promise<StoredBall> {
      const stored: StoredBall = {
        ...input,
        seq: nextSeq++,
        createdAt: new Date().toISOString(),
      }
      rows.push(stored)
      return stored
    },

    async updateBallCommentary(seq: number, commentary: string): Promise<void> {
      const target = rows.find((b) => b.seq === seq)
      if (target) {
        target.commentary = commentary
      }
    },

    async pruneOldCycles(matchId: string, minCycleToKeep: number): Promise<number> {
      if (minCycleToKeep <= 1) return 0
      let removed = 0
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].matchId === matchId && rows[i].cycle < minCycleToKeep) {
          rows.splice(i, 1)
          removed += 1
        }
      }
      return removed
    },
  }
}
