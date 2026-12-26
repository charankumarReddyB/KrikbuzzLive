export type Role = 'fan' | 'admin'

export interface AuthUser {
  id: string
  email: string
  name: string
  role: Role
}

export interface AuthResult {
  token: string
  user: AuthUser
}

export interface SignupInput {
  email: string
  password: string
  name: string
}

export interface LoginInput {
  email: string
  password: string
}

export interface GoogleOAuthStartResult {
  url: string
  pkceToken: string
}

export interface GoogleOAuthExchangeInput {
  code: string
  pkceToken: string
  flowId?: string
}

export interface AuthService {
  signup(input: SignupInput): Promise<AuthResult>
  login(input: LoginInput): Promise<AuthResult>
  verifyToken(token: string): Promise<AuthUser | null>
  startGoogleOAuth?(redirectTo: string): Promise<GoogleOAuthStartResult>
  exchangeGoogleOAuth?(input: GoogleOAuthExchangeInput): Promise<AuthResult>
}

export type TeamCode = 'IND' | 'AUS' | 'ENG' | 'SA' | 'NZ' | 'PAK' | 'SL' | 'WI'
export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye'

export interface DeliveryInput {
  matchId: string
  cycle: number
  innings: number
  overNumber: number
  ballInOver: number
  over: string
  ball: string
  runs: number
  extras: number
  extraType: ExtraType | null
  isLegal: boolean
  isWicket: boolean
  batter: string
  nonStriker: string
  bowler: string
  dismissal: string | null
  commentary: string
}

export interface StoredBall extends DeliveryInput {
  seq: number
  createdAt: string
}

export interface BatterStat {
  name: string
  dismissal: string
  runs: number
  balls: number
  fours: number
  sixes: number
  strikeRate: string
  notOut: boolean
}

export interface BowlerStat {
  name: string
  overs: string
  maidens: number
  runs: number
  wickets: number
  economy: string
}

export interface ScoreboardSnapshot {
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
  extras: { total: number; wides: number; noballs: number; byes: number; legbyes: number }
  striker: string
  nonStriker: string
  currentBowler: string
  statusText: string
  batters: BatterStat[]
  bowlers: BowlerStat[]
  fallOfWickets: string[]
  overTotals: number[]
}

export interface BallEvent extends StoredBall {
  type: 'ball'
  totalRuns: number
  scoreboard: ScoreboardSnapshot
}

export interface InningsScoreLine {
  inning: string
  runs: number
  wickets: number
  overs: string
}

export interface MatchSummary {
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

export interface ExternalFeedMeta {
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

export interface BallStore {
  getBallsSince(matchId: string, since: number): Promise<StoredBall[]>
  getBallsForCycles(matchId: string, minCycle: number, afterSeq?: number): Promise<StoredBall[]>
  getCurrentCycleBalls(matchId: string): Promise<{ cycle: number; lastSeq: number; balls: StoredBall[] }>
  insertBall(input: DeliveryInput): Promise<StoredBall>
  updateBallCommentary(seq: number, commentary: string): Promise<void>
  pruneOldCycles?(matchId: string, minCycleToKeep: number): Promise<number>
}

export type PredictionBucket = '0-5' | '6-10' | '11+'

export interface PredictionInput {
  matchId: string
  cycle: number
  innings: number
  over: number
  userId: string
  bucket: PredictionBucket
}

export interface PredictionRecord extends PredictionInput {
  id: string
  points: number | null
  actualRuns: number | null
  actualBucket: PredictionBucket | null
  settledAt: string | null
  createdAt: string
}

export interface OpenPredictionWindow {
  cycle: number
  innings: number
  over: number
  wrapsToNextCycle: boolean
}

export interface LeaderboardEntry {
  rank: number
  userId: string
  name: string
  avatar: string
  points: number
  correct: number
  settledCount: number
}

export interface PredictionStore {
  createPrediction(input: PredictionInput): Promise<PredictionRecord>
  listUserPredictions(matchId: string, userId: string, limit?: number): Promise<PredictionRecord[]>
  getUnsettledOvers(matchId: string): Promise<Array<{ cycle: number; innings: number; over: number }>>
  settleOver(input: {
    matchId: string
    cycle: number
    innings: number
    over: number
    actualRuns: number
    actualBucket: PredictionBucket
    scoreForBucket: (predicted: PredictionBucket) => number
  }): Promise<number>
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>
}

export interface ChatMessage {
  id: string
  matchId: string
  userId: string
  authorName: string
  text: string
  createdAt: string
}

export interface ChatMessageInput {
  matchId: string
  userId: string
  authorName: string
  text: string
}

export interface ChatStore {
  insertMessage(input: ChatMessageInput): Promise<ChatMessage>
  listRecentMessages(matchId: string, limit?: number): Promise<ChatMessage[]>
}

export interface ModerationResult {
  allowed: boolean
  reason?: string
  source: 'ai' | 'fallback'
}

export interface ChatModerator {
  moderate(text: string): Promise<ModerationResult>
}

export interface CommentaryResult {
  text: string
  source: 'ai' | 'template'
  cached?: boolean
}

export interface CommentaryUsage {
  dateUtc: string
  aiCallsToday: number
  dailyCap: number
  remainingToday: number
  cachedDeliveries: number
}

export interface CachedCommentary {
  deliveryKey: string
  matchId: string
  commentary: string
  source: 'ai' | 'template'
  createdAt: string
}

export interface CommentaryStore {
  getByKey(deliveryKey: string): Promise<CachedCommentary | null>
  save(entry: Omit<CachedCommentary, 'createdAt'>): Promise<void>
  countAiToday(matchId: string, sinceIso: string): Promise<number>
  countCached(matchId: string): Promise<number>
}

export interface CommentaryGenerator {
  generateForBall(ball: StoredBall): Promise<CommentaryResult>
}

export interface AskResult {
  answer: string
  cycle: number
  source: 'ai' | 'template' | 'refusal'
}

export interface MatchAsker {
  ask(matchId: string, question: string): Promise<AskResult>
}

export interface InningsSummary {
  matchId: string
  cycle: number
  innings: number
  highlights: [string, string, string]
  source: 'ai' | 'template'
  createdAt: string
}

export interface WsBroadcastSample {
  seq: number
  recipients: number
  serializeMs: number
  p50SendMs: number
  p95SendMs: number
  maxSendMs: number
  measuredAt: string
}

export interface WsFanoutMetrics {
  lastBroadcast: WsBroadcastSample | null
  recentBroadcasts: WsBroadcastSample[]
}

export interface InningsSummaryStore {
  getByCycleInnings(matchId: string, cycle: number, innings: number): Promise<InningsSummary | null>
  getLatest(matchId: string): Promise<InningsSummary | null>
  getByScriptHash?(scriptHash: string, innings: number): Promise<InningsSummary | null>
  saveForScriptHash?(scriptHash: string, entry: Omit<InningsSummary, 'createdAt'>): Promise<InningsSummary>
  countAiToday?(sinceIso: string): Promise<number>
  save(entry: Omit<InningsSummary, 'createdAt'>): Promise<InningsSummary>
}

export class AppError extends Error {
  readonly statusCode: number

  constructor(statusCode: number, message: string) {
    super(message)
    this.name = 'AppError'
    this.statusCode = statusCode
  }
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser
    }
  }
}
