import { useCallback, useEffect, useRef, useState } from 'react'
import {
  api,
  type BallEvent,
  type ChatMessageItem,
  type CommentaryUsage,
  type ExternalFeedMeta,
  type InningsSummaryItem,
  type MatchSummary,
  type ScoreboardSnapshot,
} from './services'

export type WsStatus = 'connecting' | 'live' | 'reconnecting' | 'error'
export type UiFeedBadge =
  | 'LIVE'
  | 'CONNECTING'
  | 'RECONNECTING'
  | 'DELAYED'
  | 'COMPLETED'
  | 'QUOTA EXHAUSTED'
  | 'ERROR'

export interface LiveMatchState {
  matches: MatchSummary[]
  commentaryUsage: CommentaryUsage | null
  feedMeta: ExternalFeedMeta | null
  inningsSummary: InningsSummaryItem | null
  loading: boolean
  refreshing: boolean
  error: string
  refreshError: string
  lastSyncAt: string | null
  balls: BallEvent[]
  cycleBalls: BallEvent[]
  scoreboard: ScoreboardSnapshot | null
  latestAnimatedBall: BallEvent | null
  wsStatus: WsStatus
  lastSeq: number
  leaderboardSignal: number
  latestChatMessage: ChatMessageItem | null
  reconnect: () => void
  manualRefresh: () => Promise<void>
  clearAnimation: () => void
}

const MAX_RETAINED_BALLS = 80
const isDev = Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV)

function devLog(message: string, details?: Record<string, unknown>) {
  if (!isDev) return
  console.info(`[KrikbuzzLive] ${message}`, details ?? '')
}

function mergeBalls(existing: BallEvent[], incoming: BallEvent[]): BallEvent[] {
  if (incoming.length === 0) return existing
  const bySeq = new Map<number, BallEvent>()
  for (const ball of existing) {
    bySeq.set(ball.seq, ball)
  }
  for (const ball of incoming) {
    bySeq.set(ball.seq, ball)
  }
  const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)
  return merged.length > MAX_RETAINED_BALLS ? merged.slice(-MAX_RETAINED_BALLS) : merged
}

function mergeMatches(prev: MatchSummary[], incoming: MatchSummary[], matchId: string): MatchSummary[] {
  const prevDemo = prev.find((m) => m.id === matchId)
  return incoming.map((m) =>
    m.id === matchId && prevDemo && prevDemo.latestSeq >= m.latestSeq ? prevDemo : m,
  )
}

export function deriveMatchFeedBadge(
  match: MatchSummary | undefined,
  wsStatus: WsStatus,
  feedMeta: ExternalFeedMeta | null,
  lastBallAt: string | null,
  nowMs = Date.now(),
): UiFeedBadge {
  if (match && match.source !== 'demo') {
    if (match.type === 'Result') return 'COMPLETED'
    if (feedMeta?.quotaExhausted) return 'QUOTA EXHAUSTED'
    if (feedMeta?.state === 'error' || feedMeta?.rateLimited) return 'ERROR'
    if (feedMeta?.state === 'reconnecting') return 'RECONNECTING'
    if (feedMeta?.state === 'connecting') return 'CONNECTING'
    if (match.type === 'Live') {
      if (feedMeta?.state === 'delayed' || feedMeta?.stale) return 'DELAYED'
      const updatedIso = match.lastUpdatedAt ?? feedMeta?.lastUpdatedAt ?? null
      const windowMs = (feedMeta?.cacheTtlMs ?? 180_000) * 2
      if (updatedIso && nowMs - Date.parse(updatedIso) > windowMs) return 'DELAYED'
      return 'LIVE'
    }
    return wsStatus === 'live' ? 'LIVE' : wsStatus === 'reconnecting' ? 'RECONNECTING' : 'CONNECTING'
  }

  if (wsStatus === 'error') return 'ERROR'
  if (wsStatus === 'reconnecting') return 'RECONNECTING'
  if (wsStatus === 'connecting') return 'CONNECTING'
  if (lastBallAt && nowMs - Date.parse(lastBallAt) > 15_000) return 'DELAYED'
  return 'LIVE'
}

export function useLiveMatch(matchId = 'demo'): LiveMatchState {
  const [matches, setMatches] = useState<MatchSummary[]>([])
  const [commentaryUsage, setCommentaryUsage] = useState<CommentaryUsage | null>(null)
  const [feedMeta, setFeedMeta] = useState<ExternalFeedMeta | null>(null)
  const [inningsSummary, setInningsSummary] = useState<InningsSummaryItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [refreshError, setRefreshError] = useState('')
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null)
  const [balls, setBalls] = useState<BallEvent[]>([])
  const [latestAnimatedBall, setLatestAnimatedBall] = useState<BallEvent | null>(null)
  const [wsStatus, setWsStatus] = useState<WsStatus>('connecting')
  const [lastSeq, setLastSeq] = useState(0)
  const [leaderboardSignal, setLeaderboardSignal] = useState(0)
  const [latestChatMessage, setLatestChatMessage] = useState<ChatMessageItem | null>(null)

  const lastSeqRef = useRef(0)
  const wsRef = useRef<WebSocket | null>(null)
  const retryTimerRef = useRef<number>(0)
  const fallbackPollRef = useRef<number>(0)
  const fallbackFailuresRef = useRef(0)
  const refreshInFlightRef = useRef(false)
  const refreshAbortRef = useRef<AbortController | null>(null)
  const retryCountRef = useRef(0)
  const disposedRef = useRef(false)

  const applyIncomingBalls = useCallback((incoming: BallEvent[], animateLatest: boolean) => {
    const fresh = incoming.filter((b) => b.seq > lastSeqRef.current).sort((a, b) => a.seq - b.seq)
    if (fresh.length === 0) return

    const newest = fresh[fresh.length - 1]
    lastSeqRef.current = newest.seq
    setLastSeq(newest.seq)
    setLastSyncAt(newest.createdAt || new Date().toISOString())
    setBalls((prev) => mergeBalls(prev, fresh))

    setMatches((prev) =>
      prev.map((m) =>
        m.id === newest.matchId
          ? {
              ...m,
              sa: `${newest.scoreboard.runs}/${newest.scoreboard.wickets} (${newest.scoreboard.overs})`,
              status: newest.scoreboard.statusText,
              latestSeq: newest.seq,
              currentCycle: newest.cycle,
              lastUpdatedAt: newest.createdAt,
              scoreboard: newest.scoreboard,
            }
          : m,
      ),
    )

    if (animateLatest) {
      setLatestAnimatedBall(newest)
    }
  }, [])

  const applyMatchesResponse = useCallback(
    (res: { matches: MatchSummary[]; commentaryUsage?: CommentaryUsage; feedMeta?: ExternalFeedMeta }) => {
      setMatches((prev) => mergeMatches(prev, res.matches, matchId))
      if (res.commentaryUsage) setCommentaryUsage(res.commentaryUsage)
      if (res.feedMeta) {
        setFeedMeta(res.feedMeta)
        if (res.feedMeta.lastUpdatedAt) {
          setLastSyncAt((prev) => prev ?? res.feedMeta!.lastUpdatedAt)
        }
        devLog('Matches refreshed', {
          state: res.feedMeta.state,
          hasLiveMatches: res.feedMeta.hasLiveMatches,
          hitsToday: res.feedMeta.hitsToday,
          hitsLimit: res.feedMeta.hitsLimit,
        })
      }
    },
    [matchId],
  )

  const manualRefresh = useCallback(async () => {
    if (disposedRef.current || refreshInFlightRef.current) return
    if (feedMeta?.quotaExhausted) {
      setRefreshError(feedMeta.error || 'Cricket API quota exhausted. Showing historical snapshot.')
      return
    }
    refreshInFlightRef.current = true
    setRefreshing(true)
    setRefreshError('')
    refreshAbortRef.current?.abort()
    const controller = new AbortController()
    refreshAbortRef.current = controller

    try {
      const [matchesRes, ballsRes] = await Promise.all([
        api.matches(controller.signal, true),
        api.balls(matchId, lastSeqRef.current, controller.signal),
      ])
      if (disposedRef.current) return
      applyMatchesResponse(matchesRes)
      applyIncomingBalls(ballsRes.balls, false)
      setLastSyncAt(new Date().toISOString())
      fallbackFailuresRef.current = 0
    } catch (err) {
      if (disposedRef.current || controller.signal.aborted) return
      setRefreshError(err instanceof Error ? err.message : 'Unable to refresh live feed.')
    } finally {
      if (!disposedRef.current) setRefreshing(false)
      refreshInFlightRef.current = false
    }
  }, [applyIncomingBalls, applyMatchesResponse, feedMeta?.error, feedMeta?.quotaExhausted, matchId])

  const openSocket = useCallback(() => {
    if (disposedRef.current) return
    window.clearTimeout(retryTimerRef.current)
    wsRef.current?.close()

    setWsStatus((prev) => (prev === 'live' || prev === 'reconnecting' ? 'reconnecting' : 'connecting'))

    const socket = api.connect(matchId, lastSeqRef.current)
    wsRef.current = socket

    socket.onopen = () => {
      if (disposedRef.current || wsRef.current !== socket) return
      retryCountRef.current = 0
      setWsStatus('live')
      setError('')
      devLog('WebSocket connected', { matchId, since: lastSeqRef.current })
    }

    socket.onmessage = (event) => {
      if (disposedRef.current || wsRef.current !== socket) return
      try {
        const parsed = JSON.parse(String(event.data)) as
          | BallEvent
          | { type: 'leaderboard'; matchId: string }
          | { type: 'chat'; matchId: string; message: ChatMessageItem }
          | { type: 'commentary'; matchId: string; deliverySeq: number; over: string; text: string; source: 'ai' | 'template' }
          | { type: 'summary'; matchId: string; summary: InningsSummaryItem }
          | { type: 'matches'; matches: MatchSummary[]; feedMeta?: ExternalFeedMeta }
        if (parsed?.type === 'matches' && Array.isArray(parsed.matches)) {
          applyMatchesResponse({ matches: parsed.matches, feedMeta: parsed.feedMeta })
          setLastSyncAt(new Date().toISOString())
          return
        }
        if (parsed?.type === 'summary' && parsed.summary) {
          setInningsSummary(parsed.summary)
          return
        }
        if (parsed?.type === 'leaderboard') {
          setLeaderboardSignal((n) => n + 1)
          return
        }
        if (parsed?.type === 'chat' && parsed.message) {
          setLatestChatMessage(parsed.message)
          return
        }
        if (parsed?.type === 'commentary' && typeof parsed.deliverySeq === 'number') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === parsed.deliverySeq ? { ...b, commentary: parsed.text } : b)),
          )
          return
        }
        if (parsed?.type !== 'ball' || typeof parsed.seq !== 'number') return
        applyIncomingBalls([parsed], true)
      } catch {
        /* Ignore malformed WebSocket payloads. */
      }
    }

    socket.onerror = () => {
      if (disposedRef.current || wsRef.current !== socket) return
      socket.close()
    }

    socket.onclose = () => {
      if (disposedRef.current || wsRef.current !== socket) return
      wsRef.current = null
      setWsStatus('reconnecting')
      const delay = Math.min(10_000, 800 * Math.pow(2, retryCountRef.current))
      retryCountRef.current += 1
      devLog('WebSocket closed, scheduling reconnect', { delayMs: delay })
      retryTimerRef.current = window.setTimeout(openSocket, delay)
    }
  }, [applyIncomingBalls, applyMatchesResponse, matchId])

  useEffect(() => {
    disposedRef.current = false
    const controller = new AbortController()

    async function bootstrap() {
      setLoading(true)
      setError('')
      setRefreshError('')
      lastSeqRef.current = 0
      setLastSeq(0)
      setBalls([])
      setLatestAnimatedBall(null)

      try {
        const matchesRes = await api.matches(controller.signal)
        if (disposedRef.current) return
        applyMatchesResponse(matchesRes)
        setLastSyncAt((prev) => prev ?? matchesRes.feedMeta?.lastUpdatedAt ?? new Date().toISOString())
        setLoading(false)

        const targetMatch = matchesRes.matches.find((m) => m.id === matchId)
        const sinceCursor = Math.max(0, (targetMatch?.latestSeq ?? 0) - MAX_RETAINED_BALLS)

        const [ballsRes, summaryRes] = await Promise.all([
          api.balls(matchId, sinceCursor, controller.signal).catch(() => ({ balls: [] as BallEvent[] })),
          api.summary(matchId, controller.signal).catch(() => ({ summary: null })),
        ])
        if (disposedRef.current || controller.signal.aborted) return
        applyIncomingBalls(ballsRes.balls, false)
        if (summaryRes.summary) setInningsSummary(summaryRes.summary)
        openSocket()
      } catch (err) {
        if (disposedRef.current || controller.signal.aborted) return
        setLoading(false)
        setWsStatus('error')
        setError(err instanceof Error ? err.message : 'Unable to reach live match feed.')
      }
    }

    bootstrap()

    return () => {
      disposedRef.current = true
      controller.abort()
      refreshAbortRef.current?.abort()
      window.clearTimeout(fallbackPollRef.current)
      window.clearTimeout(retryTimerRef.current)
      wsRef.current?.close()
      wsRef.current = null
    }
  }, [applyIncomingBalls, applyMatchesResponse, matchId, openSocket])

  // Controlled fallback poll ONLY when WebSocket is disconnected and live matches exist,
  // using exponential backoff and never hammering a rate-limited upstream feed.
  useEffect(() => {
    window.clearTimeout(fallbackPollRef.current)
    const hasLive = matches.some((m) => m.type === 'Live')
    if (wsStatus === 'live' || !hasLive || feedMeta?.rateLimited) {
      return
    }

    const delayMs = Math.min(300_000, 15_000 * Math.pow(2, fallbackFailuresRef.current))
    fallbackPollRef.current = window.setTimeout(async () => {
      if (disposedRef.current || refreshInFlightRef.current || document.hidden) return
      refreshInFlightRef.current = true
      const controller = new AbortController()
      refreshAbortRef.current = controller
      try {
        const [matchesRes, ballsRes] = await Promise.all([
          api.matches(controller.signal),
          api.balls(matchId, lastSeqRef.current, controller.signal),
        ])
        if (disposedRef.current) return
        fallbackFailuresRef.current = 0
        applyMatchesResponse(matchesRes)
        applyIncomingBalls(ballsRes.balls, false)
      } catch {
        fallbackFailuresRef.current = Math.min(4, fallbackFailuresRef.current + 1)
      } finally {
        refreshInFlightRef.current = false
      }
    }, delayMs)

    return () => window.clearTimeout(fallbackPollRef.current)
  }, [applyIncomingBalls, applyMatchesResponse, feedMeta?.rateLimited, matchId, matches, wsStatus])

  const reconnect = useCallback(() => {
    retryCountRef.current = 0
    openSocket()
  }, [openSocket])

  const clearAnimation = useCallback(() => {
    setLatestAnimatedBall(null)
  }, [])

  const latestBall = balls.at(-1)
  const demoSummary = matches.find((m) => m.id === matchId)
  const activeCycle = latestBall?.cycle ?? demoSummary?.currentCycle ?? 1
  const cycleBalls = balls.filter((b) => b.cycle === activeCycle)
  const scoreboard = latestBall?.scoreboard ?? demoSummary?.scoreboard ?? null

  return {
    matches,
    commentaryUsage,
    feedMeta,
    inningsSummary,
    loading,
    refreshing,
    error,
    refreshError,
    lastSyncAt,
    balls,
    cycleBalls,
    scoreboard,
    latestAnimatedBall,
    wsStatus,
    lastSeq,
    leaderboardSignal,
    latestChatMessage,
    reconnect,
    manualRefresh,
    clearAnimation,
  }
}
