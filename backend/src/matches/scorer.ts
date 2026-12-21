import type { BallEvent, BallStore, PredictionStore, StoredBall } from '../types.js'
import {
  bucketForRuns,
  evaluateOver,
  scorePrediction,
  settlePendingCompletedOvers,
} from './predictions.js'

export interface OverScorerOptions {
  ballStore: BallStore
  predictionStore: PredictionStore
  matchId: string
  onSettled?: (matchId: string) => void
  retryDelaysMs?: readonly number[]
}

export interface OverScorer {
  scheduleSettle(event: BallEvent, cycleBalls: readonly StoredBall[]): void
  settlePendingNow(): Promise<number>
  stop(): void
}

const DEFAULT_RETRY_DELAYS = [500, 1500, 3000] as const

export function createOverScorer({
  ballStore,
  predictionStore,
  matchId,
  onSettled,
  retryDelaysMs = DEFAULT_RETRY_DELAYS,
}: OverScorerOptions): OverScorer {
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let stopped = false

  function scheduleRetry(): void {
    if (stopped || retryTimer) return
    const delay = retryDelaysMs[Math.min(retryAttempt, retryDelaysMs.length - 1)]
    retryAttempt += 1

    retryTimer = setTimeout(() => {
      retryTimer = null
      if (stopped) return
      void settlePendingNow()
    }, delay)
    retryTimer.unref?.()
  }

  async function settlePendingNow(): Promise<number> {
    try {
      const count = await settlePendingCompletedOvers(ballStore, predictionStore, matchId)
      retryAttempt = 0
      if (count > 0) {
        onSettled?.(matchId)
      }
      return count
    } catch (error) {
      console.error('Catch-up prediction scoring failed; scheduling retry:', error)
      scheduleRetry()
      return 0
    }
  }

  async function settleCompletedOver(
    event: BallEvent,
    over: number,
    totalRuns: number,
  ): Promise<void> {
    try {
      const actualBucket = bucketForRuns(totalRuns)
      await predictionStore.settleOver({
        matchId: event.matchId,
        cycle: event.cycle,
        innings: event.innings,
        over,
        actualRuns: totalRuns,
        actualBucket,
        scoreForBucket: (predicted) => scorePrediction(predicted, actualBucket),
      })
      retryAttempt = 0
      onSettled?.(event.matchId)
    } catch (error) {
      console.error(
        `Prediction scoring failed for cycle ${event.cycle} over ${over}; scheduling retry:`,
        error,
      )
      scheduleRetry()
    }
  }

  return {
    scheduleSettle(event: BallEvent, cycleBalls: readonly StoredBall[]): void {
      if (stopped) return
      const over = event.overNumber + 1
      const status = evaluateOver(cycleBalls, event.innings, over)
      if (!status.complete) return

      // Fire-and-forget so WebSocket ball broadcast never waits for prediction scoring.
      void settleCompletedOver(event, over, status.totalRuns)
    },

    settlePendingNow,

    stop(): void {
      stopped = true
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
    },
  }
}
