import type {
  BatterStat,
  BowlerStat,
  ExternalFeedMeta,
  InningsScoreLine,
  MatchSummary,
  ScoreboardSnapshot,
} from '../types.js'

/**
 * TEMPORARY EVALUATION ADAPTER for https://github.com/blacff07/cricket-api.
 * Not wired into Express routes, WebSocket hub, Supabase, or the frontend.
 */

export interface BlacLiveMatchItem {
  id: number | string
  teams?: string[]
  title?: string
  status?: string
  start_time?: string | null
}

export interface BlacDetailedScoreResponse {
  match_id: number | string
  title: string
  teams?: string[]
  status?: string
  start_time?: string | null
  current_score?: {
    team?: string
    runs?: number
    wickets?: number
    overs?: number | string
  } | null
  run_rate?: number | null
  batting?: Array<{
    name?: string
    runs?: number
    balls?: number
    fours?: number
    sixes?: number
    sr?: number
  }>
  bowling?: Array<{
    name?: string
    overs?: number | string
    maidens?: number
    runs?: number
    wickets?: number
    econ?: number
  }>
}

export interface BlacNormalizedResult {
  matches: MatchSummary[]
  detailScoreboard: ScoreboardSnapshot | null
  supportsBallByBall: false
  meta: ExternalFeedMeta
}

function normalizeStatus(raw?: string): MatchSummary['type'] {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === 'live') return 'Live'
  if (value === 'completed' || value === 'result') return 'Result'
  return 'Upcoming'
}

function toShortCode(name: string): string {
  const cleaned = name.trim()
  if (!cleaned) return 'TBA'
  const words = cleaned.split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0])
      .join('')
      .toUpperCase()
  }
  return cleaned.slice(0, 3).toUpperCase()
}

function extractEmbeddedCompactScores(title: string): Array<{
  code: string
  score: string
  runs: number
  wickets: number
  overs: string
}> {
  // Matches compact Cricbuzz homepage strings such as:
  // "T20MLS149 (19.5)BRH152-5 (18.1)Brisbane Heat won by 5 wkts"
  const pattern = /\b([A-Z]{2,6})\s*(\d+)(?:-(\d+))?\s*\(([^)]+)\)/g
  const out: Array<{ code: string; score: string; runs: number; wickets: number; overs: string }> = []
  let match: RegExpExecArray | null
  while ((match = pattern.exec(title)) !== null) {
    const code = match[1].toUpperCase()
    const runs = Number(match[2])
    const wickets = match[3] !== undefined ? Number(match[3]) : 10
    const overs = match[4].trim()
    out.push({
      code,
      score: `${runs}/${wickets} (${overs})`,
      runs,
      wickets,
      overs,
    })
  }
  return out
}

export function mapBlacListItem(raw: BlacLiveMatchItem, updatedAtIso: string): MatchSummary | null {
  if (raw.id === undefined || raw.id === null || !raw.title) return null

  const type = normalizeStatus(raw.status)
  const embedded = extractEmbeddedCompactScores(raw.title)
  const teamAName = raw.teams?.[0]?.trim() || embedded[0]?.code || 'Team A'
  const teamBName = raw.teams?.[1]?.trim() || embedded[1]?.code || 'Team B'

  const codeA = embedded[0]?.code || toShortCode(teamAName)
  const codeB = embedded[1]?.code || toShortCode(teamBName)

  const inningsScores: InningsScoreLine[] = embedded.map((line) => ({
    inning: line.code,
    runs: line.runs,
    wickets: line.wickets,
    overs: line.overs,
  }))

  return {
    id: String(raw.id),
    type,
    event: raw.title,
    venue: 'Cricbuzz (unparsed venue)',
    a: codeA,
    b: codeB,
    teamAName,
    teamBName,
    sa: embedded[0]?.score || (type === 'Upcoming' ? '' : '—'),
    sb: embedded[1]?.score || (type === 'Upcoming' ? '' : '—'),
    status: raw.status?.trim() || raw.start_time || 'Unknown',
    latestSeq: 0,
    currentCycle: 1,
    source: 'live-api',
    lastUpdatedAt: updatedAtIso,
    ...(inningsScores.length > 0 ? { inningsScores } : {}),
  }
}

export function mapBlacDetailToScoreboard(raw: BlacDetailedScoreResponse): ScoreboardSnapshot | null {
  if (!raw.current_score) return null

  const oversNum = Number(raw.current_score.overs ?? 0)
  const wholeOvers = Math.floor(oversNum)
  const ballsPart = Math.round((oversNum - wholeOvers) * 10)
  const legalBalls = wholeOvers * 6 + ballsPart

  const batters: BatterStat[] = (raw.batting ?? []).map((b) => ({
    name: b.name?.trim() || 'Unknown',
    dismissal: 'not provided by scraper',
    runs: Number(b.runs ?? 0),
    balls: Number(b.balls ?? 0),
    fours: Number(b.fours ?? 0),
    sixes: Number(b.sixes ?? 0),
    strikeRate: Number(b.sr ?? 0).toFixed(2),
    notOut: true,
  }))

  const bowlers: BowlerStat[] = (raw.bowling ?? []).map((bw) => ({
    name: bw.name?.trim() || 'Unknown',
    overs: String(bw.overs ?? '0'),
    maidens: Number(bw.maidens ?? 0),
    runs: Number(bw.runs ?? 0),
    wickets: Number(bw.wickets ?? 0),
    economy: Number(bw.econ ?? 0).toFixed(2),
  }))

  return {
    runs: Number(raw.current_score.runs ?? 0),
    wickets: Number(raw.current_score.wickets ?? 0),
    legalBalls,
    overs: String(raw.current_score.overs ?? '0.0'),
    totalOvers: 20,
    runRate: Number(raw.run_rate ?? 0),
    requiredRate: null,
    target: 0,
    runsNeeded: 0,
    ballsRemaining: 0,
    partnership: { runs: 0, balls: 0 },
    extras: { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 },
    striker: batters[0]?.name ?? 'Unavailable',
    nonStriker: batters[1]?.name ?? 'Unavailable',
    currentBowler: bowlers[0]?.name ?? 'Unavailable',
    statusText: raw.status?.trim() || 'Unknown',
    batters,
    bowlers,
    fallOfWickets: [],
    overTotals: [],
  }
}

export interface BlacAdapterOptions {
  baseUrl?: string
  timeoutMs?: number
  fetchFn?: typeof fetch
  now?: () => number
}

export function createTemporaryBlacCricketAdapter({
  baseUrl = 'https://blac-cricket-api.vercel.app',
  timeoutMs = 8000,
  fetchFn = fetch,
  now = () => Date.now(),
}: BlacAdapterOptions = {}) {
  const cleanBase = baseUrl.replace(/\/$/, '')

  async function fetchJson<T>(path: string): Promise<{ status: number; body: T | null; error?: string }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
      const res = await fetchFn(`${cleanBase}${path}`, { signal: controller.signal })
      const body = (await res.json().catch(() => null)) as T | null
      return { status: res.status, body }
    } catch (error) {
      return { status: 0, body: null, error: error instanceof Error ? error.message : String(error) }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async evaluateFeed(matchId?: string | number): Promise<BlacNormalizedResult> {
      const updatedAtIso = new Date(now()).toISOString()
      const listRes = await fetchJson<{
        success?: boolean
        data?: { matches?: BlacLiveMatchItem[] }
        message?: string
      }>('/live-matches')

      if (listRes.status !== 200 || !listRes.body?.success || !Array.isArray(listRes.body.data?.matches)) {
        return {
          matches: [],
          detailScoreboard: null,
          supportsBallByBall: false,
          meta: {
            provider: 'blacff07/cricket-api (temporary eval)',
            endpoint: '/live-matches',
            state: 'error',
            lastUpdatedAt: null,
            cacheTtlMs: 30_000,
            hasLiveMatches: false,
            stale: true,
            error: listRes.error ?? listRes.body?.message ?? `HTTP ${listRes.status}`,
          },
        }
      }

      const matches = listRes.body.data.matches
        .map((m) => mapBlacListItem(m, updatedAtIso))
        .filter((m): m is MatchSummary => m !== null)

      const targetId = matchId ?? matches.find((m) => m.type === 'Live')?.id ?? matches[0]?.id
      let detailScoreboard: ScoreboardSnapshot | null = null
      let detailError: string | undefined

      if (targetId !== undefined) {
        const detailRes = await fetchJson<{
          success?: boolean
          data?: BlacDetailedScoreResponse
          message?: string
        }>(`/matches/${encodeURIComponent(String(targetId))}/live`)

        if (detailRes.status === 200 && detailRes.body?.success && detailRes.body.data) {
          detailScoreboard = mapBlacDetailToScoreboard(detailRes.body.data)
        } else {
          detailError = detailRes.error ?? detailRes.body?.message ?? `Detail HTTP ${detailRes.status}`
        }
      }

      const hasLiveMatches = matches.some((m) => m.type === 'Live')
      return {
        matches,
        detailScoreboard,
        supportsBallByBall: false,
        meta: {
          provider: 'blacff07/cricket-api (temporary eval)',
          endpoint: '/live-matches + /matches/:id/live',
          state: detailError ? 'delayed' : hasLiveMatches ? 'live' : 'completed',
          lastUpdatedAt: updatedAtIso,
          cacheTtlMs: 30_000,
          hasLiveMatches,
          stale: Boolean(detailError),
          ...(detailError ? { error: detailError } : {}),
        },
      }
    },
  }
}
