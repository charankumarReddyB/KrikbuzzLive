import type { BallStore, PredictionStore } from '../types.js'
import type { WebSocketHub } from '../ws.js'

export interface PruneDemoHistoryOptions {
  ballStore: Pick<BallStore, 'pruneOldCycles'>
  predictionStore: Pick<PredictionStore, 'getUnsettledOvers'>
  matchId: string
  currentCycle: number
  retainedCycles: number
  lastPrunedMinCycle?: number
  wsHub?: Pick<WebSocketHub, 'pruneReplayCacheBeforeCycle'> | null
}

export interface PruneDemoHistoryResult {
  removed: number
  keptFromCycle: number
}

/**
 * Prunes completed demo cycles older than `retainedCycles`, always keeping
 * `currentCycle` and any older cycle that still has unsettled predictions.
 */
export async function pruneDemoHistoryCycles(
  options: PruneDemoHistoryOptions,
): Promise<PruneDemoHistoryResult> {
  const retained = Math.max(1, Math.floor(options.retainedCycles))
  const prevKeepCycle = options.lastPrunedMinCycle ?? 0
  const targetKeepCycle = options.currentCycle - retained + 1
  if (targetKeepCycle <= 1 || targetKeepCycle <= prevKeepCycle || !options.ballStore.pruneOldCycles) {
    return { removed: 0, keptFromCycle: prevKeepCycle }
  }

  // Propagate lookup failures so transient DB errors never prune an unsettled cycle.
  const unsettled = await options.predictionStore.getUnsettledOvers(options.matchId)
  const minUnsettledCycle = unsettled.reduce(
    (min, item) => (item.cycle < min ? item.cycle : min),
    targetKeepCycle,
  )
  const safeKeepCycle = Math.min(targetKeepCycle, minUnsettledCycle)
  if (safeKeepCycle <= 1 || safeKeepCycle <= prevKeepCycle) {
    return { removed: 0, keptFromCycle: prevKeepCycle }
  }

  const removed = await options.ballStore.pruneOldCycles(options.matchId, safeKeepCycle)
  options.wsHub?.pruneReplayCacheBeforeCycle(options.matchId, safeKeepCycle)
  return { removed, keptFromCycle: safeKeepCycle }
}
