const env = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env
const base = env.VITE_API_BASE_URL?.trim().replace(/\/$/, '') ?? ''
const wsBase = env.VITE_WS_URL?.trim() ?? ''
const match = (id: string) => `/api/matches/${encodeURIComponent(id)}`

export type UserRole = 'fan' | 'admin'
export type AuthUser = { id: string; email: string; name: string; role: UserRole }
export type StoredIdentity = { id: string; email: string; name: string }
export type AuthResponse = { token: string; user: AuthUser }
export type GoogleStartResponse = { url: string; pkceToken: string }
export type HealthResponse = { status: string }

export type TeamCode = 'IND' | 'AUS' | 'ENG' | 'SA' | 'NZ' | 'PAK' | 'SL' | 'WI'

export type BatterStat = {
  name: string
  dismissal: string
  runs: number
  balls: number
  fours: number
  sixes: number
  strikeRate: string
  notOut: boolean
}

export type BowlerStat = {
  name: string
  overs: string
  maidens: number
  runs: number
  wickets: number
  economy: string
}

export type ScoreboardSnapshot = {
  runs: number
  wickets: number
  legalBalls: number
  overs: string
  totalOvers: number
  runRate: number
  requiredRate: number | null
  target: number
  runsNeeded: number
  ballsRemaining: number
  partnership: { runs: number; balls: number }
  extras: { total: number; wides: number; noballs: number; byes?: number; legbyes?: number }
  striker: string
  nonStriker: string
  currentBowler: string
  statusText: string
  batters: BatterStat[]
  bowlers: BowlerStat[]
  fallOfWickets: string[]
  overTotals: number[]
}

export type BallEvent = {
  type: 'ball'
  seq: number
  matchId: string
  cycle: number
  innings: number
  overNumber: number
  ballInOver: number
  over: string
  ball: string
  runs: number
  extras: number
  totalRuns: number
  extraType: 'wide' | 'noball' | null
  isLegal: boolean
  isWicket: boolean
  batter: string
  nonStriker: string
  bowler: string
  dismissal: string | null
  commentary: string
  createdAt: string
  scoreboard: ScoreboardSnapshot
}

export type InningsScoreLine = {
  inning: string
  runs: number
  wickets: number
  overs: string
}

export type MatchSummary = {
  id: string
  type: 'Live' | 'Upcoming' | 'Result'
  event: string
  venue: string
  a: string
  b: string
  teamAName?: string
  teamBName?: string
  sa: string
  sb: string
  status: string
  latestSeq: number
  currentCycle: number
  source?: 'demo' | 'live-api' | 'static'
  lastUpdatedAt?: string
  inningsScores?: InningsScoreLine[]
  scoreboard?: ScoreboardSnapshot
  simulatorRunning?: boolean
  simulatorEnabled?: boolean
}

export type FeedConnectionState =
  | 'live'
  | 'connecting'
  | 'reconnecting'
  | 'delayed'
  | 'completed'
  | 'error'
  | 'disabled'

export type ExternalFeedMeta = {
  provider: string
  endpoint: string
  state: FeedConnectionState
  lastUpdatedAt: string | null
  cacheTtlMs: number
  hasLiveMatches: boolean
  hitsToday?: number
  hitsLimit?: number
  callsToday?: number
  dailyCap?: number
  rateLimited?: boolean
  quotaExhausted?: boolean
  stale?: boolean
  error?: string
}

export type CommentaryUsage = {
  dateUtc: string
  aiCallsToday: number
  dailyCap: number
  remainingToday: number
  cachedDeliveries: number
}

export type MatchesResponse = {
  matches: MatchSummary[]
  commentaryUsage?: CommentaryUsage
  feedMeta?: ExternalFeedMeta
}
export type BallsResponse = { balls: BallEvent[] }
export type SimulateResponse = { status: string; matchId: string; action: string | null; running?: boolean; message?: string }

export type PredictionBucket = '0-5' | '6-10' | '11+'

export type PredictionRecord = {
  id: string
  matchId: string
  cycle: number
  innings: number
  over: number
  userId: string
  bucket: PredictionBucket
  points: number | null
  actualRuns: number | null
  actualBucket: PredictionBucket | null
  settledAt: string | null
  createdAt: string
}

export type OpenPredictionWindow = {
  cycle: number
  innings: number
  over: number
  wrapsToNextCycle: boolean
}

export type LeaderboardEntry = {
  rank: number
  userId: string
  name: string
  avatar: string
  points: number
  correct: number
  settledCount: number
}

export type CreatePredictionResponse = {
  prediction: PredictionRecord
  openWindow: OpenPredictionWindow
}

export type LeaderboardResponse = {
  leaderboard: LeaderboardEntry[]
  openWindow: OpenPredictionWindow
  myPredictions?: PredictionRecord[]
}

export type ChatMessageItem = {
  id: string
  matchId: string
  userId: string
  authorName: string
  text: string
  createdAt: string
}

export type ChatHistoryResponse = { messages: ChatMessageItem[] }
export type PostChatResponse = { message: ChatMessageItem }
export type AskResponse = { answer: string }
export type InningsSummaryItem = {
  matchId: string
  cycle: number
  innings: number
  highlights: [string, string, string]
  source: 'ai' | 'template'
  createdAt: string
}
export type SummaryResponse = { summary: InningsSummaryItem | null }

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function request<T>(path: string, data?: unknown, accessToken?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data), signal,
  })
  if (!response.ok) {
    let message = `Request failed (${response.status}).`
    try {
      const payload = (await response.json()) as { error?: unknown }
      if (typeof payload.error === 'string' && payload.error.trim()) {
        message = payload.error
      }
    } catch { /* Keep the HTTP status message when the body is not JSON. */ }
    throw new ApiError(response.status, message)
  }
  return response.json() as Promise<T>
}

function buildWebSocketUrl(matchId: string, since: number): URL {
  let url: URL
  if (wsBase) {
    url = new URL(wsBase, window.location.origin)
    if (url.protocol === 'https:' || (window.location.protocol === 'https:' && url.protocol === 'ws:')) {
      url.protocol = 'wss:'
    } else if (url.protocol === 'http:') {
      url.protocol = 'ws:'
    }
    if (!url.pathname || url.pathname === '/') {
      url.pathname = '/ws'
    }
  } else {
    const origin = base ? new URL(base, window.location.origin) : new URL(window.location.origin)
    const wsProtocol =
      origin.protocol === 'https:' || window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    url = new URL(`${wsProtocol}//${origin.host}/ws`)
  }
  url.searchParams.set('matchId', matchId)
  url.searchParams.set('since', String(since))
  return url
}

export const api = {
  health: (signal?: AbortSignal) => request<HealthResponse>('/api/health', undefined, undefined, signal),
  signup: (name: string, email: string, password: string) => request<AuthResponse>('/api/auth/signup', { name, email, password }),
  login: (email: string, password: string) => request<AuthResponse>('/api/auth/login', { email, password }),
  googleStart: (redirectTo: string) => request<GoogleStartResponse>('/api/auth/google/start', { redirectTo }),
  googleExchange: (code: string, pkceToken: string, flowId?: string) =>
    request<AuthResponse>('/api/auth/google/exchange', { code, pkceToken, ...(flowId ? { flowId } : {}) }),
  matches: (signal?: AbortSignal, refresh = false) =>
    request<MatchesResponse>(refresh ? '/api/matches?refresh=1' : '/api/matches', undefined, undefined, signal),
  summary: (id: string, signal?: AbortSignal) => request<SummaryResponse>(`${match(id)}/summary`, undefined, undefined, signal),
  balls: (id: string, since = 0, signal?: AbortSignal) => request<BallsResponse>(`${match(id)}/balls?${new URLSearchParams({ since: String(since) })}`, undefined, undefined, signal),
  prediction: (id: string, innings: number, over: number, bucket: PredictionBucket, token: string) =>
    request<CreatePredictionResponse>(`${match(id)}/predictions`, { innings, over, bucket }, token),
  leaderboard: (id: string, token?: string, signal?: AbortSignal) =>
    request<LeaderboardResponse>(`${match(id)}/leaderboard`, undefined, token, signal),
  chatHistory: (id: string, signal?: AbortSignal) => request<ChatHistoryResponse>(`${match(id)}/chat`, undefined, undefined, signal),
  chat: (id: string, message: string, token: string) => request<PostChatResponse>(`${match(id)}/chat`, { text: message }, token),
  ask: (id: string, question: string, token?: string) => request<AskResponse>(`${match(id)}/ask`, { question }, token),
  simulate: (id: string, action: 'start' | 'stop', token: string) => {
    if (!token) throw new Error('An authenticated session is required.')
    return request<SimulateResponse>(`${match(id)}/simulate`, { action }, token)
  },
  verifyRole: async (token: string, signal?: AbortSignal): Promise<'admin' | 'fan' | 'invalid'> => {
    const response = await fetch(`${base}${match('eng-sa')}/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
      signal,
    })
    if (response.status === 200) return 'admin'
    if (response.status === 403) return 'fan'
    if (response.status === 401) return 'invalid'
    throw new ApiError(response.status, `Role check failed (${response.status}).`)
  },
  connect: (matchId: string, since = 0) => new WebSocket(buildWebSocketUrl(matchId, since)),
}
