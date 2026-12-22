import crypto from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { SupabaseConfig } from '../supabase.js'
import {
  AppError,
  type BallEvent,
  type BallStore,
  type InningsSummary,
  type InningsSummaryStore,
  type ScoreboardSnapshot,
  type StoredBall,
} from '../types.js'
import { calculateScoreboard } from './scoreboard.js'
import { DEMO_MATCH_ID } from './script.js'

interface SummaryRow {
  match_id: string
  cycle: number
  innings: number
  highlights: [string, string, string] | string[]
  source: 'ai' | 'template'
  created_at: string
}

function mapRow(row: SummaryRow): InningsSummary {
  const list = Array.isArray(row.highlights) ? row.highlights.slice(0, 3) : []
  while (list.length < 3) list.push('Innings completed.')
  return {
    matchId: row.match_id,
    cycle: row.cycle,
    innings: row.innings,
    highlights: [String(list[0]), String(list[1]), String(list[2])],
    source: row.source,
    createdAt: row.created_at,
  }
}

function isMissingSummaryTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  return (
    error.code === 'PGRST205' ||
    error.code === '42P01' ||
    /schema cache|innings_summaries.*does not exist/i.test(error.message ?? '')
  )
}

export function buildInningsScriptHash(
  matchId: string,
  innings: number,
  balls: readonly StoredBall[],
): string {
  const canonical = balls.map((b) =>
    [
      b.over,
      b.ball,
      b.batter,
      b.bowler,
      b.runs,
      b.extras,
      b.extraType ?? 'legal',
      b.isWicket ? 'W' : 'ok',
      b.dismissal ?? '',
    ].join('|'),
  )
  const digest = crypto
    .createHash('sha256')
    .update(`${matchId}|i${innings}|${canonical.join('\n')}`)
    .digest('hex')
    .slice(0, 24)
  return `script:${digest}`
}

export function createSupabaseSummaryStore(config: SupabaseConfig): InningsSummaryStore {
  const adminClient: SupabaseClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  const fallbackStore = createInMemorySummaryStore()
  let warnedMissingTable = false

  function warnMissingOnce(): void {
    if (warnedMissingTable) return
    warnedMissingTable = true
    console.warn('Supabase table public.innings_summaries not found; using in-memory summary store until SQL is run.')
  }

  return {
    async getByCycleInnings(matchId: string, cycle: number, innings: number): Promise<InningsSummary | null> {
      const { data, error } = await adminClient
        .from('innings_summaries')
        .select('*')
        .eq('match_id', matchId)
        .eq('cycle', cycle)
        .eq('innings', innings)
        .maybeSingle<SummaryRow>()

      if (error) {
        if (isMissingSummaryTableError(error)) {
          warnMissingOnce()
          return fallbackStore.getByCycleInnings(matchId, cycle, innings)
        }
        console.error('Failed to read innings summary:', error.message)
        throw new AppError(500, 'Failed to read innings summary.')
      }

      return data ? mapRow(data) : null
    },

    async getLatest(matchId: string): Promise<InningsSummary | null> {
      const { data, error } = await adminClient
        .from('innings_summaries')
        .select('*')
        .eq('match_id', matchId)
        .order('cycle', { ascending: false })
        .order('innings', { ascending: false })
        .limit(1)
        .maybeSingle<SummaryRow>()

      if (error) {
        if (isMissingSummaryTableError(error)) {
          warnMissingOnce()
          return fallbackStore.getLatest(matchId)
        }
        console.error('Failed to read latest innings summary:', error.message)
        throw new AppError(500, 'Failed to read innings summary.')
      }

      return data ? mapRow(data) : null
    },

    async getByScriptHash(scriptHash: string, innings: number): Promise<InningsSummary | null> {
      const { data, error } = await adminClient
        .from('innings_summaries')
        .select('*')
        .eq('match_id', scriptHash)
        .eq('cycle', 0)
        .eq('innings', innings)
        .maybeSingle<SummaryRow>()

      if (error) {
        if (isMissingSummaryTableError(error)) {
          warnMissingOnce()
          return fallbackStore.getByScriptHash!(scriptHash, innings)
        }
        console.error('Failed to read script-hash innings summary:', error.message)
        throw new AppError(500, 'Failed to read innings summary cache.')
      }

      return data ? mapRow(data) : null
    },

    async saveForScriptHash(
      scriptHash: string,
      entry: Omit<InningsSummary, 'createdAt'>,
    ): Promise<InningsSummary> {
      const { data, error } = await adminClient
        .from('innings_summaries')
        .upsert(
          {
            match_id: scriptHash,
            cycle: 0,
            innings: entry.innings,
            highlights: entry.highlights,
            source: entry.source,
          },
          { onConflict: 'match_id,cycle,innings' },
        )
        .select('*')
        .single<SummaryRow>()

      if (error || !data) {
        if (isMissingSummaryTableError(error)) {
          warnMissingOnce()
          return fallbackStore.saveForScriptHash!(scriptHash, entry)
        }
        console.error('Failed to save script-hash innings summary:', error?.message ?? 'no data')
        throw new AppError(500, 'Failed to save innings summary cache.')
      }

      return mapRow(data)
    },

    async countAiToday(sinceIso: string): Promise<number> {
      const { count, error } = await adminClient
        .from('innings_summaries')
        .select('match_id', { count: 'exact', head: true })
        .like('match_id', 'script:%')
        .eq('source', 'ai')
        .gte('created_at', sinceIso)

      if (error) {
        if (isMissingSummaryTableError(error)) {
          warnMissingOnce()
          return fallbackStore.countAiToday!(sinceIso)
        }
        console.error('Failed to count daily AI innings summaries:', error.message)
        return 0
      }

      return count ?? 0
    },

    async save(entry: Omit<InningsSummary, 'createdAt'>): Promise<InningsSummary> {
      const { data, error } = await adminClient
        .from('innings_summaries')
        .upsert(
          {
            match_id: entry.matchId,
            cycle: entry.cycle,
            innings: entry.innings,
            highlights: entry.highlights,
            source: entry.source,
          },
          { onConflict: 'match_id,cycle,innings' },
        )
        .select('*')
        .single<SummaryRow>()

      if (error || !data) {
        if (isMissingSummaryTableError(error)) {
          warnMissingOnce()
          return fallbackStore.save(entry)
        }
        console.error('Failed to persist innings summary:', error?.message ?? 'no data')
        throw new AppError(500, 'Failed to save innings summary.')
      }

      return mapRow(data)
    },
  }
}

export function createInMemorySummaryStore(seed: InningsSummary[] = []): InningsSummaryStore {
  const map = new Map<string, InningsSummary>()
  for (const item of seed) {
    map.set(`${item.matchId}:${item.cycle}:${item.innings}`, item)
  }

  return {
    async getByCycleInnings(matchId: string, cycle: number, innings: number): Promise<InningsSummary | null> {
      return map.get(`${matchId}:${cycle}:${innings}`) ?? null
    },

    async getLatest(matchId: string): Promise<InningsSummary | null> {
      const entries = Array.from(map.values())
        .filter((s) => s.matchId === matchId)
        .sort((a, b) => b.cycle - a.cycle || b.innings - a.innings)
      return entries[0] ?? null
    },

    async getByScriptHash(scriptHash: string, innings: number): Promise<InningsSummary | null> {
      return map.get(`${scriptHash}:0:${innings}`) ?? null
    },

    async saveForScriptHash(
      scriptHash: string,
      entry: Omit<InningsSummary, 'createdAt'>,
    ): Promise<InningsSummary> {
      const stored: InningsSummary = { ...entry, matchId: scriptHash, cycle: 0, createdAt: new Date().toISOString() }
      map.set(`${scriptHash}:0:${entry.innings}`, stored)
      return stored
    },

    async countAiToday(sinceIso: string): Promise<number> {
      let total = 0
      for (const item of map.values()) {
        if (item.matchId.startsWith('script:') && item.source === 'ai' && item.createdAt >= sinceIso) {
          total += 1
        }
      }
      return total
    },

    async save(entry: Omit<InningsSummary, 'createdAt'>): Promise<InningsSummary> {
      const stored: InningsSummary = { ...entry, createdAt: new Date().toISOString() }
      map.set(`${entry.matchId}:${entry.cycle}:${entry.innings}`, stored)
      return stored
    },
  }
}

export function isInningsComplete(sb: ScoreboardSnapshot): boolean {
  return sb.legalBalls > 0 && (sb.runs >= sb.target || sb.ballsRemaining === 0 || sb.wickets >= 10)
}

export function buildGroundedHighlights(sb: ScoreboardSnapshot): [string, string, string] {
  const topBatter = [...sb.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]
  const topBowler = [...sb.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0]
  const bestOverRuns = sb.overTotals.length > 0 ? Math.max(...sb.overTotals) : 0
  const bestOverIndex = bestOverRuns > 0 ? sb.overTotals.indexOf(bestOverRuns) + 1 : 1

  const h1 = `Result & total: India finished on ${sb.runs}/${sb.wickets} in ${sb.overs} overs (target ${sb.target}) — ${sb.statusText}.`
  const h2 = topBatter
    ? `Batting standouts: ${topBatter.name} led with ${topBatter.runs}${topBatter.notOut ? '*' : ''} off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes); biggest over was Over ${bestOverIndex} (${bestOverRuns} runs).`
    : `Extras & pacing: Run rate finished at ${sb.runRate.toFixed(2)} with ${sb.extras.total} extras conceded.`
  const h3 = topBowler
    ? `Bowling impact: ${topBowler.name} returned ${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs (economy ${topBowler.economy}); extras totaled ${sb.extras.total}.`
    : `Innings discipline: ${sb.wickets} wickets fell across ${sb.overs} overs.`

  return [h1, h2, h3]
}

function collectAllowedNumbers(sb: ScoreboardSnapshot): Set<string> {
  const nums = new Set<string>([
    '2',
    String(sb.runs),
    String(sb.wickets),
    String(Math.max(0, 10 - sb.wickets)),
    sb.overs,
    String(sb.totalOvers),
    String(sb.target),
    String(sb.runsNeeded),
    String(sb.ballsRemaining),
    String(sb.partnership.runs),
    String(sb.partnership.balls),
    sb.runRate.toFixed(2),
    String(sb.extras.total),
    String(sb.extras.wides),
    String(sb.extras.noballs),
    String(sb.extras.byes),
    String(sb.extras.legbyes),
    ...sb.overTotals.map((r) => String(r)),
    ...sb.overTotals.map((_, i) => String(i + 1)),
  ])

  for (const b of sb.batters) {
    nums.add(String(b.runs))
    nums.add(String(b.balls))
    nums.add(String(b.fours))
    nums.add(String(b.sixes))
    nums.add(b.strikeRate)
  }

  for (const bw of sb.bowlers) {
    nums.add(bw.overs)
    nums.add(String(bw.runs))
    nums.add(String(bw.wickets))
    nums.add(String(bw.maidens))
    nums.add(bw.economy)
  }

  return nums
}

export function verifyHighlightsNumbers(highlights: readonly string[], sb: ScoreboardSnapshot): boolean {
  if (highlights.length !== 3 || highlights.some((h) => !h.trim())) return false
  const allowed = collectAllowedNumbers(sb)
  for (const line of highlights) {
    const matches = line.match(/\d+(?:\.\d+)?/g) ?? []
    for (const token of matches) {
      if (!allowed.has(token)) {
        return false
      }
    }
  }
  return true
}

const SUMMARY_SYSTEM_PROMPT = [
  'You summarize a completed cricket innings into EXACTLY 3 concise highlights.',
  'Use ONLY facts and numbers present in STATS_JSON. Never invent any numbers or player stats.',
  'Reply ONLY with JSON: {"highlights": [string, string, string]}.',
].join(' ')

export interface InningsSummaryWorker {
  maybeGenerateForBall(event: BallEvent, cycleBalls: readonly StoredBall[]): void
  generateNow(matchId: string, cycle: number, innings: number, balls: readonly StoredBall[]): Promise<InningsSummary | null>
  getLatest(matchId: string): Promise<InningsSummary | null>
}

export function createInningsSummaryWorker({
  ballStore,
  summaryStore = createInMemorySummaryStore(),
  groqApiKey,
  geminiApiKey,
  groqModel = 'openai/gpt-oss-20b',
  geminiModel = 'gemini-3.5-flash-lite',
  dailyCap = 10,
  timeoutMs = 5000,
  fetchFn = fetch,
  now = () => Date.now(),
  onSummary,
}: {
  ballStore: BallStore
  summaryStore?: InningsSummaryStore
  groqApiKey?: string
  geminiApiKey?: string
  groqModel?: string
  geminiModel?: string
  dailyCap?: number
  timeoutMs?: number
  fetchFn?: typeof fetch
  now?: () => number
  onSummary?: (matchId: string, summary: InningsSummary) => void
}): InningsSummaryWorker {
  const inFlight = new Map<string, Promise<InningsSummary | null>>()
  const scriptCache = new Map<string, InningsSummary>()
  let capDayUtc = new Date(now()).toISOString().slice(0, 10)
  let aiCallsToday = 0
  let initializedCap = false

  async function syncDailyCap(): Promise<void> {
    const today = new Date(now()).toISOString().slice(0, 10)
    if (today !== capDayUtc) {
      capDayUtc = today
      aiCallsToday = 0
      initializedCap = false
    }
    if (!initializedCap) {
      initializedCap = true
      if (summaryStore.countAiToday) {
        const persisted = await summaryStore.countAiToday(`${capDayUtc}T00:00:00.000Z`)
        aiCallsToday = Math.max(aiCallsToday, persisted)
      }
    }
  }

  function parseValidHighlights(rawContent: string, sb: ScoreboardSnapshot): [string, string, string] | null {
    const parsed = JSON.parse(rawContent.trim()) as { highlights?: unknown }
    if (!Array.isArray(parsed.highlights) || parsed.highlights.length !== 3) return null
    const clean = parsed.highlights.map((h) => String(h).trim())
    if (!verifyHighlightsNumbers(clean, sb)) return null
    return [clean[0], clean[1], clean[2]]
  }

  async function requestAiHighlights(sb: ScoreboardSnapshot): Promise<[string, string, string] | null> {
    if (!groqApiKey && !geminiApiKey) return null

    const statsPayload = JSON.stringify({
      score: `${sb.runs}/${sb.wickets}`,
      overs: sb.overs,
      totalOvers: sb.totalOvers,
      target: sb.target,
      wicketsRemaining: Math.max(0, 10 - sb.wickets),
      runRate: sb.runRate.toFixed(2),
      status: sb.statusText,
      partnership: sb.partnership,
      extras: sb.extras,
      topBatters: [...sb.batters].sort((a, b) => b.runs - a.runs).slice(0, 3),
      topBowlers: [...sb.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, 3),
      overTotals: sb.overTotals,
    })

    if (groqApiKey) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      try {
        const res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqApiKey}` },
          body: JSON.stringify({
            model: groqModel,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
              { role: 'user', content: `STATS_JSON=${statsPayload}` },
            ],
          }),
        })
        if (!res.ok) throw new Error(`Groq summary HTTP ${res.status}`)
        const payload = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
        const parsed = parseValidHighlights(payload.choices?.[0]?.message?.content ?? '', sb)
        if (parsed) return parsed
        console.warn('Innings summary Groq reply failed validation; falling back.')
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        console.warn('Innings summary Groq fallback triggered:', msg)
      } finally {
        clearTimeout(timer)
      }
    }

    if (geminiApiKey) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`
        const res = await fetchFn(url, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiApiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SUMMARY_SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: `STATS_JSON=${statsPayload}` }] }],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
          }),
        })
        if (!res.ok) throw new Error(`Gemini summary HTTP ${res.status}`)
        const payload = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
        }
        const parsed = parseValidHighlights(payload.candidates?.[0]?.content?.parts?.[0]?.text ?? '', sb)
        if (parsed) return parsed
        console.warn('Innings summary Gemini reply failed validation; using template fallback.')
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        console.warn('Innings summary Gemini fallback triggered:', msg)
      } finally {
        clearTimeout(timer)
      }
    }

    return null
  }

  async function generateNow(
    matchId: string,
    cycle: number,
    innings: number,
    balls: readonly StoredBall[],
  ): Promise<InningsSummary | null> {
    const key = `${matchId}:${cycle}:${innings}`
    const active = inFlight.get(key)
    if (active) return active

    const run = (async () => {
      const existing = await summaryStore.getByCycleInnings(matchId, cycle, innings)
      if (existing) return existing

      const sb = calculateScoreboard(balls)
      if (!isInningsComplete(sb)) return null

      // Reuse cached AI summary for identical repeating innings script across cycles and restarts.
      const scriptHash = buildInningsScriptHash(matchId, innings, balls)
      const cacheKey = `${scriptHash}:${innings}`
      let cached = scriptCache.get(cacheKey) ?? null
      if (!cached && summaryStore.getByScriptHash) {
        cached = await summaryStore.getByScriptHash(scriptHash, innings)
        if (cached) {
          scriptCache.set(cacheKey, cached)
        }
      }

      if (cached) {
        const reused = await summaryStore.save({
          matchId,
          cycle,
          innings,
          highlights: cached.highlights,
          source: cached.source,
        })
        onSummary?.(matchId, reused)
        return reused
      }

      await syncDailyCap()
      const underCap = aiCallsToday < dailyCap
      let aiHighlights: [string, string, string] | null = null
      if (underCap && (groqApiKey || geminiApiKey)) {
        aiCallsToday += 1
        aiHighlights = await requestAiHighlights(sb)
      }

      const highlights = aiHighlights ?? buildGroundedHighlights(sb)
      const source: 'ai' | 'template' = aiHighlights ? 'ai' : 'template'

      if (aiHighlights && summaryStore.saveForScriptHash) {
        const canonical = await summaryStore.saveForScriptHash(scriptHash, {
          matchId: scriptHash,
          cycle: 0,
          innings,
          highlights,
          source,
        })
        scriptCache.set(cacheKey, canonical)
      }

      const saved = await summaryStore.save({
        matchId,
        cycle,
        innings,
        highlights,
        source,
      })
      onSummary?.(matchId, saved)
      return saved
    })().finally(() => {
      inFlight.delete(key)
    })

    inFlight.set(key, run)
    return run
  }

  return {
    maybeGenerateForBall(event: BallEvent, cycleBalls: readonly StoredBall[]): void {
      if (!isInningsComplete(event.scoreboard)) return
      void generateNow(event.matchId, event.cycle, event.innings, cycleBalls).catch((error) => {
        console.error('Failed to generate innings summary:', error)
      })
    },

    generateNow,

    async getLatest(matchId: string): Promise<InningsSummary | null> {
      const existing = await summaryStore.getLatest(matchId)
      if (existing) return existing
      if (matchId !== DEMO_MATCH_ID) return null
      const current = await ballStore.getCurrentCycleBalls(matchId)
      if (current.balls.length === 0) return null
      const latestInnings = current.balls.at(-1)?.innings ?? 2
      return generateNow(matchId, current.cycle, latestInnings, current.balls)
    },
  }
}
