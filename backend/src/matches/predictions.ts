import type {
  BallStore,
  OpenPredictionWindow,
  PredictionBucket,
  PredictionStore,
  StoredBall,
} from '../types.js'
import { DEMO_TOTAL_OVERS } from './script.js'

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+']
export const DEMO_PREDICTION_INNINGS = 2

export function isPredictionBucket(value: unknown): value is PredictionBucket {
  return value === '0-5' || value === '6-10' || value === '11+'
}

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5'
  if (runs <= 10) return '6-10'
  return '11+'
}

export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): number {
  const diff = Math.abs(PREDICTION_BUCKETS.indexOf(predicted) - PREDICTION_BUCKETS.indexOf(actual))
  if (diff === 0) return 10
  if (diff === 1) return 3
  return 0
}

/**
 * Over numbers are 1-based (1..DEMO_TOTAL_OVERS), corresponding to ball.overNumber (0..DEMO_TOTAL_OVERS - 1).
 * During the final over of a cycle, predictions open for Over 1 of the next cycle (cycle + 1).
 */
export function getOpenPredictionWindow(
  currentCycle: number,
  cycleBalls: readonly StoredBall[],
  totalOvers = DEMO_TOTAL_OVERS,
): OpenPredictionWindow {
  if (cycleBalls.length === 0) {
    return { cycle: currentCycle, innings: DEMO_PREDICTION_INNINGS, over: 1, wrapsToNextCycle: false }
  }

  const maxOverNumber = Math.max(...cycleBalls.map((b) => b.overNumber))
  if (maxOverNumber < totalOvers - 1) {
    return {
      cycle: currentCycle,
      innings: DEMO_PREDICTION_INNINGS,
      over: maxOverNumber + 2,
      wrapsToNextCycle: false,
    }
  }

  return {
    cycle: currentCycle + 1,
    innings: DEMO_PREDICTION_INNINGS,
    over: 1,
    wrapsToNextCycle: true,
  }
}

export function hasOverStarted(cycleBalls: readonly StoredBall[], over: number): boolean {
  const targetOverNumber = over - 1
  return cycleBalls.some((b) => b.overNumber === targetOverNumber)
}

export function evaluateOver(
  cycleBalls: readonly StoredBall[],
  innings: number,
  over: number,
): { complete: boolean; totalRuns: number } {
  const targetOverNumber = over - 1
  const overBalls = cycleBalls.filter(
    (b) => b.innings === innings && b.overNumber === targetOverNumber,
  )
  const legalCount = overBalls.filter((b) => b.isLegal).length
  const totalRuns = overBalls.reduce((sum, b) => sum + b.runs + b.extras, 0)
  return {
    complete: legalCount >= 6,
    totalRuns,
  }
}

/**
 * Idempotently settles any completed over that still has unsettled predictions
 * (used both after an over finishes and on server startup after a restart).
 */
export async function settlePendingCompletedOvers(
  ballStore: BallStore,
  predictionStore: PredictionStore,
  matchId: string,
): Promise<number> {
  const unsettled = await predictionStore.getUnsettledOvers(matchId)
  if (unsettled.length === 0) return 0

  const minCycle = Math.min(...unsettled.map((u) => u.cycle))
  const balls = await ballStore.getBallsForCycles(matchId, minCycle)

  let settledCount = 0
  for (const target of unsettled) {
    const cycleBalls = balls.filter((b) => b.cycle === target.cycle)
    const status = evaluateOver(cycleBalls, target.innings, target.over)
    if (!status.complete) continue

    const actualBucket = bucketForRuns(status.totalRuns)
    settledCount += await predictionStore.settleOver({
      matchId,
      cycle: target.cycle,
      innings: target.innings,
      over: target.over,
      actualRuns: status.totalRuns,
      actualBucket,
      scoreForBucket: (predicted) => scorePrediction(predicted, actualBucket),
    })
  }

  return settledCount
}
