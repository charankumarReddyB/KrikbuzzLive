import { useCallback, useEffect, useRef, useState } from 'react'
import {
  api,
  type BallEvent,
  type LeaderboardEntry,
  type OpenPredictionWindow,
  type PredictionBucket,
  type PredictionRecord,
} from './services'

export interface PredictionsLiveState {
  leaderboard: LeaderboardEntry[]
  openWindow: OpenPredictionWindow | null
  myPredictions: PredictionRecord[]
  loading: boolean
  error: string
  submitting: boolean
  submitError: string
  submit: (bucket: PredictionBucket) => Promise<void>
  refresh: () => void
  clearSubmitError: () => void
}

export function usePredictions(
  matchId: string,
  token: string | null,
  latestBall: BallEvent | null,
  leaderboardSignal: number,
): PredictionsLiveState {
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([])
  const [openWindow, setOpenWindow] = useState<OpenPredictionWindow | null>(null)
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')

  const mountedRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  const lastOverMarkerRef = useRef('')

  const fetchLatest = useCallback(
    async (silent = false) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      if (!silent) setLoading(true)

      try {
        const res = await api.leaderboard(matchId, token ?? undefined, controller.signal)
        if (!mountedRef.current || controller.signal.aborted) return
        setLeaderboard(res.leaderboard)
        setOpenWindow(res.openWindow)
        setMyPredictions(res.myPredictions ?? [])
        setError('')
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Unable to load predictions and leaderboard.')
      } finally {
        if (mountedRef.current && !controller.signal.aborted) {
          setLoading(false)
        }
      }
    },
    [matchId, token],
  )

  useEffect(() => {
    mountedRef.current = true
    setMyPredictions([])
    setSubmitError('')
    setError('')
    fetchLatest(false)
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [fetchLatest])

  // Refresh openWindow when a new over begins so the next-over prompt opens immediately.
  useEffect(() => {
    if (!latestBall) return
    const overMarker = `${latestBall.cycle}:${latestBall.overNumber}`
    if (overMarker === lastOverMarkerRef.current) return
    lastOverMarkerRef.current = overMarker
    fetchLatest(true)
  }, [fetchLatest, latestBall])

  // Refresh leaderboard and settled points only after the server emits {"type":"leaderboard"}.
  useEffect(() => {
    if (leaderboardSignal === 0) return
    fetchLatest(true)
  }, [fetchLatest, leaderboardSignal])

  const submit = useCallback(
    async (bucket: PredictionBucket) => {
      if (!token || !openWindow || submitting) return
      setSubmitting(true)
      setSubmitError('')
      try {
        const res = await api.prediction(matchId, openWindow.innings, openWindow.over, bucket, token)
        if (!mountedRef.current) return
        setOpenWindow(res.openWindow)
        setMyPredictions((prev) => [res.prediction, ...prev.filter((p) => p.id !== res.prediction.id)].slice(0, 12))
        await fetchLatest(true)
      } catch (err) {
        if (!mountedRef.current) return
        setSubmitError(err instanceof Error ? err.message : 'Could not submit prediction.')
        await fetchLatest(true)
      } finally {
        if (mountedRef.current) setSubmitting(false)
      }
    },
    [fetchLatest, matchId, openWindow, submitting, token],
  )

  return {
    leaderboard,
    openWindow,
    myPredictions,
    loading,
    error,
    submitting,
    submitError,
    submit,
    refresh: () => fetchLatest(false),
    clearSubmitError: () => setSubmitError(''),
  }
}
