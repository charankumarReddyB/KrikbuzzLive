import crypto from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { SupabaseConfig } from '../supabase.js'
import {
  AppError,
  type LeaderboardEntry,
  type PredictionBucket,
  type PredictionInput,
  type PredictionRecord,
  type PredictionStore,
} from '../types.js'
import { PREDICTION_BUCKETS } from './predictions.js'

interface PredictionRow {
  id: string
  match_id: string
  cycle: number
  innings: number
  over: number
  user_id: string
  bucket: PredictionBucket
  points: number | null
  actual_runs: number | null
  actual_bucket: PredictionBucket | null
  settled_at: string | null
  created_at: string
}

interface SqlLeaderboardRow {
  user_id: string
  name: string
  points: number | string
  correct: number | string
  settled_count: number | string
}

function mapPredictionRow(row: PredictionRow): PredictionRecord {
  return {
    id: row.id,
    matchId: row.match_id,
    cycle: row.cycle,
    innings: row.innings,
    over: row.over,
    userId: row.user_id,
    bucket: row.bucket,
    points: row.points,
    actualRuns: row.actual_runs,
    actualBucket: row.actual_bucket,
    settledAt: row.settled_at,
    createdAt: row.created_at,
  }
}

function makeAvatar(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  }
  return name.trim().slice(0, 2).toUpperCase() || 'FN'
}

function buildLeaderboardFromRows(
  settledRows: Array<{ userId: string; points: number | null }>,
  namesByUserId: Map<string, string>,
): LeaderboardEntry[] {
  const totals = new Map<string, { points: number; correct: number; settledCount: number }>()

  for (const row of settledRows) {
    const pts = row.points ?? 0
    const entry = totals.get(row.userId) ?? { points: 0, correct: 0, settledCount: 0 }
    entry.points += pts
    if (pts === 10) entry.correct += 1
    entry.settledCount += 1
    totals.set(row.userId, entry)
  }

  return Array.from(totals.entries())
    .map(([userId, stats]) => {
      const name = namesByUserId.get(userId) ?? 'Fan'
      return {
        rank: 0,
        userId,
        name,
        avatar: makeAvatar(name),
        points: stats.points,
        correct: stats.correct,
        settledCount: stats.settledCount,
      }
    })
    .sort((a, b) => b.points - a.points || b.correct - a.correct || a.name.localeCompare(b.name))
    .map((entry, idx) => ({ ...entry, rank: idx + 1 }))
}

export function createSupabasePredictionStore(config: SupabaseConfig): PredictionStore {
  const adminClient: SupabaseClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })

  async function getLeaderboardPaginatedFallback(matchId: string): Promise<LeaderboardEntry[]> {
    const pageSize = 1000
    const settledRows: Array<{ user_id: string; points: number | null }> = []
    let cursorId = ''

    while (true) {
      let query = adminClient
        .from('predictions')
        .select('id, user_id, points')
        .eq('match_id', matchId)
        .not('settled_at', 'is', null)
        .order('id', { ascending: true })
        .limit(pageSize)

      if (cursorId) {
        query = query.gt('id', cursorId)
      }

      const { data, error } = await query
      if (error) {
        console.error('Failed to fetch leaderboard predictions:', error.message)
        throw new AppError(500, 'Failed to load leaderboard.')
      }

      const page = data as Array<{ id: string; user_id: string; points: number | null }>
      if (page.length === 0) break

      settledRows.push(...page)
      cursorId = page[page.length - 1].id
      if (page.length < pageSize) break
    }

    if (settledRows.length === 0) return []

    const userIds = Array.from(new Set(settledRows.map((r) => r.user_id)))
    const names = new Map<string, string>()

    for (let i = 0; i < userIds.length; i += 500) {
      const batch = userIds.slice(i, i + 500)
      const { data: profiles, error: profilesError } = await adminClient
        .from('profiles')
        .select('id, name')
        .in('id', batch)

      if (profilesError) {
        console.error('Failed to load leaderboard profiles:', profilesError.message)
        throw new AppError(500, 'Failed to load leaderboard.')
      }

      for (const p of profiles as Array<{ id: string; name: string }>) {
        names.set(p.id, p.name)
      }
    }

    return buildLeaderboardFromRows(
      settledRows.map((r) => ({ userId: r.user_id, points: r.points })),
      names,
    )
  }

  return {
    async createPrediction(input: PredictionInput): Promise<PredictionRecord> {
      const { data, error } = await adminClient
        .from('predictions')
        .insert({
          match_id: input.matchId,
          cycle: input.cycle,
          innings: input.innings,
          over: input.over,
          user_id: input.userId,
          bucket: input.bucket,
        })
        .select('*')
        .single<PredictionRow>()

      if (error) {
        if (error.code === '23505') {
          throw new AppError(409, `You already submitted a prediction for Over ${input.over}.`)
        }
        console.error('Failed to insert prediction:', error.message)
        throw new AppError(500, 'Failed to save prediction.')
      }

      return mapPredictionRow(data)
    },

    async listUserPredictions(matchId: string, userId: string, limit = 12): Promise<PredictionRecord[]> {
      const { data, error } = await adminClient
        .from('predictions')
        .select('*')
        .eq('match_id', matchId)
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(limit)

      if (error) {
        console.error('Failed to load user predictions:', error.message)
        throw new AppError(500, 'Failed to load predictions.')
      }

      return (data as PredictionRow[]).map(mapPredictionRow)
    },

    async getUnsettledOvers(matchId: string): Promise<Array<{ cycle: number; innings: number; over: number }>> {
      const { data, error } = await adminClient
        .from('predictions')
        .select('cycle, innings, over')
        .eq('match_id', matchId)
        .is('settled_at', null)
        .limit(1000)

      if (error) {
        console.error('Failed to read unsettled overs:', error.message)
        throw new AppError(500, 'Failed to check unsettled predictions.')
      }

      const unique = new Map<string, { cycle: number; innings: number; over: number }>()
      for (const row of data as Array<{ cycle: number; innings: number; over: number }>) {
        unique.set(`${row.cycle}:${row.innings}:${row.over}`, row)
      }
      return Array.from(unique.values())
    },

    async settleOver({
      matchId,
      cycle,
      innings,
      over,
      actualRuns,
      actualBucket,
      scoreForBucket,
    }): Promise<number> {
      const settledAt = new Date().toISOString()
      let updated = 0

      // Atomic conditional update per bucket with settled_at IS NULL guarantees
      // a prediction is never scored twice, even across restarts or concurrent calls.
      for (const bucket of PREDICTION_BUCKETS) {
        const points = scoreForBucket(bucket)
        const { data, error } = await adminClient
          .from('predictions')
          .update({
            points,
            actual_runs: actualRuns,
            actual_bucket: actualBucket,
            settled_at: settledAt,
          })
          .eq('match_id', matchId)
          .eq('cycle', cycle)
          .eq('innings', innings)
          .eq('over', over)
          .eq('bucket', bucket)
          .is('settled_at', null)
          .select('id')

        if (error) {
          console.error('Failed to settle predictions:', error.message)
          throw new AppError(500, 'Failed to settle over predictions.')
        }

        updated += data.length
      }

      return updated
    },

    async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
      // Primary path: aggregate in Postgres via get_match_leaderboard SQL function
      // so millions of predictions collapse to 1 row per user with no 1000-row truncation.
      const { data, error } = await adminClient.rpc('get_match_leaderboard', {
        p_match_id: matchId,
      })

      if (error) {
        if (error.code === 'PGRST202') {
          return getLeaderboardPaginatedFallback(matchId)
        }
        console.error('Failed to run get_match_leaderboard RPC:', error.message)
        throw new AppError(500, 'Failed to load leaderboard.')
      }

      return (data as SqlLeaderboardRow[]).map((row, idx) => ({
        rank: idx + 1,
        userId: row.user_id,
        name: row.name,
        avatar: makeAvatar(row.name),
        points: Number(row.points),
        correct: Number(row.correct),
        settledCount: Number(row.settled_count),
      }))
    },
  }
}

export function createInMemoryPredictionStore(
  namesByUserId: Map<string, string> = new Map(),
  maxRowsPerQuery?: number,
  seedRows: PredictionRecord[] = [],
): PredictionStore {
  const rows: PredictionRecord[] = [...seedRows]

  const getSettledPage = (matchId: string, afterId: string): PredictionRecord[] => {
    const filtered = rows
      .filter((r) => r.matchId === matchId && r.settledAt !== null && (!afterId || r.id > afterId))
      .sort((a, b) => a.id.localeCompare(b.id))
    return maxRowsPerQuery && filtered.length > maxRowsPerQuery
      ? filtered.slice(0, maxRowsPerQuery)
      : filtered
  }

  return {
    async createPrediction(input: PredictionInput): Promise<PredictionRecord> {
      const exists = rows.some(
        (r) =>
          r.matchId === input.matchId &&
          r.cycle === input.cycle &&
          r.innings === input.innings &&
          r.over === input.over &&
          r.userId === input.userId,
      )
      if (exists) {
        throw new AppError(409, `You already submitted a prediction for Over ${input.over}.`)
      }

      const created: PredictionRecord = {
        ...input,
        id: crypto.randomUUID(),
        points: null,
        actualRuns: null,
        actualBucket: null,
        settledAt: null,
        createdAt: new Date().toISOString(),
      }
      rows.push(created)
      return created
    },

    async listUserPredictions(matchId: string, userId: string, limit = 12): Promise<PredictionRecord[]> {
      return rows
        .filter((r) => r.matchId === matchId && r.userId === userId)
        .slice(-limit)
        .reverse()
    },

    async getUnsettledOvers(matchId: string): Promise<Array<{ cycle: number; innings: number; over: number }>> {
      const unique = new Map<string, { cycle: number; innings: number; over: number }>()
      for (const r of rows) {
        if (r.matchId === matchId && r.settledAt === null) {
          unique.set(`${r.cycle}:${r.innings}:${r.over}`, {
            cycle: r.cycle,
            innings: r.innings,
            over: r.over,
          })
        }
      }
      return Array.from(unique.values())
    },

    async settleOver({
      matchId,
      cycle,
      innings,
      over,
      actualRuns,
      actualBucket,
      scoreForBucket,
    }): Promise<number> {
      const settledAt = new Date().toISOString()
      let updated = 0

      for (const row of rows) {
        if (
          row.matchId === matchId &&
          row.cycle === cycle &&
          row.innings === innings &&
          row.over === over &&
          row.settledAt === null
        ) {
          row.points = scoreForBucket(row.bucket)
          row.actualRuns = actualRuns
          row.actualBucket = actualBucket
          row.settledAt = settledAt
          updated += 1
        }
      }

      return updated
    },

    async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
      const settled: PredictionRecord[] = []
      let cursorId = ''

      while (true) {
        const page = getSettledPage(matchId, cursorId)
        if (page.length === 0) break
        settled.push(...page)
        cursorId = page[page.length - 1].id
        if (!maxRowsPerQuery || page.length < maxRowsPerQuery) break
      }

      return buildLeaderboardFromRows(settled, namesByUserId)
    },
  }
}
