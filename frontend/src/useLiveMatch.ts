import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type BallEvent, type ChatMessageItem, type CommentaryUsage, type MatchSummary, type ScoreboardSnapshot } from './services'

export type WsStatus = 'connecting' | 'live' | 'reconnecting' | 'error'

export interface LiveMatchState {
  matches: MatchSummary[]
  commentaryUsage: CommentaryUsage | null
  loading: boolean
  error: string
  balls: BallEvent[]
  cycleBalls: BallEvent[]
  scoreboard: ScoreboardSnapshot | null
  latestAnimatedBall: BallEvent | null
  wsStatus: WsStatus
  lastSeq: number
  leaderboardSignal: number
  latestChatMessage: ChatMessageItem | null
  reconnect: () => void
  clearAnimation: () => void
}

const MAX_RETAINED_BALLS = 80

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

export function useLiveMatch(matchId = 'demo'): LiveMatchState {
  const [matches, setMatches] = useState<MatchSummary[]>([])
  const [commentaryUsage, setCommentaryUsage] = useState<CommentaryUsage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [balls, setBalls] = useState<BallEvent[]>([])
  const [latestAnimatedBall, setLatestAnimatedBall] = useState<BallEvent | null>(null)
  const [wsStatus, setWsStatus] = useState<WsStatus>('connecting')
  const [lastSeq, setLastSeq] = useState(0)
  const [leaderboardSignal, setLeaderboardSignal] = useState(0)
  const [latestChatMessage, setLatestChatMessage] = useState<ChatMessageItem | null>(null)

  const lastSeqRef = useRef(0)
  const wsRef = useRef<WebSocket | null>(null)
  const retryTimerRef = useRef<number>(0)
  const retryCountRef = useRef(0)
  const disposedRef = useRef(false)

  const applyIncomingBalls = useCallback((incoming: BallEvent[], animateLatest: boolean) => {
    const fresh = incoming.filter((b) => b.seq > lastSeqRef.current).sort((a, b) => a.seq - b.seq)
    if (fresh.length === 0) return

    const newest = fresh[fresh.length - 1]
    lastSeqRef.current = newest.seq
    setLastSeq(newest.seq)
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
              scoreboard: newest.scoreboard,
            }
          : m,
      ),
    )

    if (animateLatest) {
      setLatestAnimatedBall(newest)
    }
  }, [])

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
    }

    socket.onmessage = (event) => {
      if (disposedRef.current || wsRef.current !== socket) return
      try {
        const parsed = JSON.parse(String(event.data)) as
          | BallEvent
          | { type: 'leaderboard'; matchId: string }
          | { type: 'chat'; matchId: string; message: ChatMessageItem }
          | { type: 'commentary'; matchId: string; deliverySeq: number; over: string; text: string; source: 'ai' | 'template' }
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
      const delay = Math.min(5000, 600 * Math.pow(2, retryCountRef.current))
      retryCountRef.current += 1
      retryTimerRef.current = window.setTimeout(openSocket, delay)
    }
  }, [applyIncomingBalls, matchId])

  useEffect(() => {
    disposedRef.current = false
    const controller = new AbortController()

    async function bootstrap() {
      setLoading(true)
      setError('')
      lastSeqRef.current = 0
      setLastSeq(0)
      setBalls([])
      setLatestAnimatedBall(null)

      try {
        const [matchesRes, ballsRes] = await Promise.all([
          api.matches(controller.signal),
          api.balls(matchId, 0, controller.signal),
        ])
        if (disposedRef.current) return
        setMatches(matchesRes.matches)
        setCommentaryUsage(matchesRes.commentaryUsage ?? null)
        applyIncomingBalls(ballsRes.balls, false)
        setLoading(false)
        openSocket()
      } catch (err) {
        if (disposedRef.current || controller.signal.aborted) return
        setLoading(false)
        setWsStatus('error')
        setError(err instanceof Error ? err.message : 'Unable to reach live match feed.')
      }
    }

    bootstrap()

    // Refresh match list every 60s so external live cricket scores stay current.
    const poll = window.setInterval(async () => {
      if (disposedRef.current) return
      try {
        const res = await api.matches()
        if (disposedRef.current) return
        setMatches((prev) => {
          const prevDemo = prev.find((m) => m.id === matchId)
          return res.matches.map((m) =>
            m.id === matchId && prevDemo && prevDemo.latestSeq >= m.latestSeq ? prevDemo : m,
          )
        })
        if (res.commentaryUsage) setCommentaryUsage(res.commentaryUsage)
      } catch {
        /* Keep current matches if periodic refresh fails. */
      }
    }, 60_000)

    return () => {
      disposedRef.current = true
      controller.abort()
      window.clearInterval(poll)
      window.clearTimeout(retryTimerRef.current)
      wsRef.current?.close()
      wsRef.current = null
    }
  }, [applyIncomingBalls, matchId, openSocket])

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
    loading,
    error,
    balls,
    cycleBalls,
    scoreboard,
    latestAnimatedBall,
    wsStatus,
    lastSeq,
    leaderboardSignal,
    latestChatMessage,
    reconnect,
    clearAnimation,
  }
}
