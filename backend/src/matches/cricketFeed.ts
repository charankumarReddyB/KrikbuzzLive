import type { InningsScoreLine, MatchSummary } from '../types.js'

interface CricApiScoreItem {
  r?: number
  w?: number
  o?: number | string
  inning?: string
}

interface CricApiMatchItem {
  id?: string
  name?: string
  matchType?: string
  status?: string
  venue?: string
  date?: string
  teams?: string[]
  teamInfo?: Array<{ name?: string; shortname?: string }>
  score?: CricApiScoreItem[]
  matchStarted?: boolean
  matchEnded?: boolean
}

export interface LiveCricketFeedOptions {
  apiKey?: string
  cacheTtlMs?: number
  timeoutMs?: number
  fetchFn?: typeof fetch
  now?: () => number
}

export interface LiveCricketFeed {
  getMatches(): Promise<MatchSummary[]>
  hasMatch(matchId: string): boolean
}

const KNOWN_CODES: Record<string, string> = {
  india: 'IND',
  australia: 'AUS',
  england: 'ENG',
  'south africa': 'SA',
  'new zealand': 'NZ',
  pakistan: 'PAK',
  'sri lanka': 'SL',
  'west indies': 'WI',
  bangladesh: 'BAN',
  afghanistan: 'AFG',
  ireland: 'IRE',
  zimbabwe: 'ZIM',
  scotland: 'SCO',
  netherlands: 'NED',
  usa: 'USA',
  'united states': 'USA',
  nepal: 'NEP',
  oman: 'OMA',
  namibia: 'NAM',
  uae: 'UAE',
  'united arab emirates': 'UAE',
}

function toTeamCode(name: string, shortname?: string): string {
  if (shortname && shortname.trim()) {
    return shortname.trim().toUpperCase().slice(0, 6)
  }
  const normalized = name.trim().toLowerCase()
  if (KNOWN_CODES[normalized]) return KNOWN_CODES[normalized]
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0])
      .join('')
      .toUpperCase()
  }
  return name.trim().slice(0, 3).toUpperCase() || 'TBA'
}

function extractInningTeam(inningLabel: string): string {
  return inningLabel
    .replace(/\s+inning\s*\d*.*$/i, '')
    .split(',')[0]
    .trim()
    .toLowerCase()
}

function formatTeamScore(scores: CricApiScoreItem[], teamName: string, otherTeamName: string): string {
  const lower = teamName.trim().toLowerCase()
  const other = otherTeamName.trim().toLowerCase()
  const matching = scores.filter((s) => {
    const label = s.inning ?? ''
    const primaryTeam = extractInningTeam(label)
    if (primaryTeam === lower) return true
    if (primaryTeam && primaryTeam === other) return false
    return label.toLowerCase().includes(lower) && !label.toLowerCase().includes(other)
  })
  if (matching.length === 0) return ''
  return matching
    .map((s) => `${s.r ?? 0}/${s.w ?? 0} (${s.o ?? 0})`)
    .join(' & ')
}

export function mapCricApiMatch(raw: CricApiMatchItem): MatchSummary | null {
  if (!raw.id || !raw.name) return null

  const teamAName = raw.teams?.[0] ?? raw.teamInfo?.[0]?.name ?? 'Team A'
  const teamBName = raw.teams?.[1] ?? raw.teamInfo?.[1]?.name ?? 'Team B'
  const shortA = raw.teamInfo?.find((t) => t.name === teamAName)?.shortname ?? raw.teamInfo?.[0]?.shortname
  const shortB = raw.teamInfo?.find((t) => t.name === teamBName)?.shortname ?? raw.teamInfo?.[1]?.shortname

  const codeA = toTeamCode(teamAName, shortA)
  const codeB = toTeamCode(teamBName, shortB)

  const rawScores = Array.isArray(raw.score) ? raw.score : []
  let sa = formatTeamScore(rawScores, teamAName, teamBName)
  let sb = formatTeamScore(rawScores, teamBName, teamAName)

  // Fallback if inning string doesn't contain full team name
  if (!sa && !sb && rawScores.length > 0) {
    if (rawScores[0]) sa = `${rawScores[0].r ?? 0}/${rawScores[0].w ?? 0} (${rawScores[0].o ?? 0})`
    if (rawScores[1]) sb = `${rawScores[1].r ?? 0}/${rawScores[1].w ?? 0} (${rawScores[1].o ?? 0})`
  }

  const inningsScores: InningsScoreLine[] = rawScores.map((s, idx) => ({
    inning: s.inning?.trim() || `Innings ${idx + 1}`,
    runs: Number(s.r ?? 0),
    wickets: Number(s.w ?? 0),
    overs: String(s.o ?? '0'),
  }))

  const type: MatchSummary['type'] = raw.matchEnded
    ? 'Result'
    : raw.matchStarted
      ? 'Live'
      : 'Upcoming'

  const formatPrefix = raw.matchType ? `${raw.matchType.toUpperCase()} · ` : ''

  return {
    id: raw.id,
    type,
    event: `${formatPrefix}${raw.name}`,
    venue: raw.venue?.trim() || 'Venue TBA',
    a: codeA,
    b: codeB,
    teamAName,
    teamBName,
    sa: sa || (type === 'Upcoming' ? '' : '—'),
    sb: sb || (type === 'Upcoming' ? '' : '—'),
    status: raw.status?.trim() || (type === 'Upcoming' ? raw.date || 'Scheduled' : 'In progress'),
    latestSeq: 0,
    currentCycle: 1,
    source: 'live-api',
    inningsScores,
  }
}

export function createLiveCricketFeed({
  apiKey,
  cacheTtlMs = 90_000,
  timeoutMs = 3000,
  fetchFn = fetch,
  now = () => Date.now(),
}: LiveCricketFeedOptions = {}): LiveCricketFeed {
  let cachedMatches: MatchSummary[] = []
  let cacheExpiresAt = -Infinity
  let inFlight: Promise<MatchSummary[]> | null = null

  async function fetchFresh(): Promise<MatchSummary[]> {
    if (!apiKey) return []

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()

    try {
      const url = `https://api.cricapi.com/v1/currentMatches?apikey=${encodeURIComponent(apiKey)}&offset=0`
      const res = await fetchFn(url, { signal: controller.signal })
      if (!res.ok) {
        throw new Error(`Cricket API HTTP ${res.status}`)
      }
      const payload = (await res.json()) as {
        status?: string
        reason?: string
        data?: CricApiMatchItem[]
      }
      if (payload.status !== 'success' || !Array.isArray(payload.data)) {
        throw new Error(`Cricket API error: ${payload.reason ?? payload.status ?? 'unknown'}`)
      }

      const mapped = payload.data
        .map(mapCricApiMatch)
        .filter((m): m is MatchSummary => m !== null)
        // Prioritize Live matches first, then Upcoming, then Results
        .sort((a, b) => {
          const order = { Live: 0, Upcoming: 1, Result: 2 }
          return order[a.type] - order[b.type]
        })
        .slice(0, 12)

      cachedMatches = mapped
      cacheExpiresAt = now() + cacheTtlMs
      return mapped
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      console.warn('Live Cricket API unavailable, keeping fallback/cached matches:', msg)
      return cachedMatches
    } finally {
      clearTimeout(timer)
      inFlight = null
    }
  }

  return {
    async getMatches(): Promise<MatchSummary[]> {
      if (!apiKey) return []
      if (now() < cacheExpiresAt) {
        return cachedMatches
      }
      if (!inFlight) {
        inFlight = fetchFresh()
      }
      return inFlight
    },

    hasMatch(matchId: string): boolean {
      return cachedMatches.some((m) => m.id === matchId)
    },
  }
}
