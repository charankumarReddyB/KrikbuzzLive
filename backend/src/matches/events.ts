import type { BallEvent, BallStore, StoredBall } from '../types.js'
import { calculateScoreboard, toBallEvent } from './scoreboard.js'

async function collectAllBallsSince(
  ballStore: BallStore,
  matchId: string,
  since: number,
): Promise<StoredBall[]> {
  const collected: StoredBall[] = []
  let cursor = since

  while (true) {
    const page = await ballStore.getBallsSince(matchId, cursor)
    const fresh = page.filter((b) => b.seq > cursor).sort((a, b) => a.seq - b.seq)
    if (fresh.length === 0) break
    collected.push(...fresh)
    cursor = fresh[fresh.length - 1].seq
  }

  return collected
}

async function collectAllCycleBalls(
  ballStore: BallStore,
  matchId: string,
  minCycle: number,
): Promise<StoredBall[]> {
  const collected: StoredBall[] = []
  let cursor = 0

  while (true) {
    const page = await ballStore.getBallsForCycles(matchId, minCycle, cursor)
    const fresh = page.filter((b) => b.seq > cursor).sort((a, b) => a.seq - b.seq)
    if (fresh.length === 0) break
    collected.push(...fresh)
    cursor = fresh[fresh.length - 1].seq
  }

  return collected
}

/**
 * Loads every ball after `since` across paginated store queries and attaches each
 * ball's cycle scoreboard computed strictly from stored deliveries up to that ball.
 */
export async function buildBallEventsSince(
  ballStore: BallStore,
  matchId: string,
  since: number,
): Promise<BallEvent[]> {
  const missed = await collectAllBallsSince(ballStore, matchId, since)
  if (missed.length === 0) return []

  const minCycle = missed[0].cycle
  const allRelevant = await collectAllCycleBalls(ballStore, matchId, minCycle)

  const cycleHistory = new Map<number, StoredBall[]>()
  const events: BallEvent[] = []

  for (const ball of allRelevant) {
    const list = cycleHistory.get(ball.cycle) ?? []
    list.push(ball)
    cycleHistory.set(ball.cycle, list)

    if (ball.seq > since) {
      const scoreboard = calculateScoreboard(list)
      events.push(toBallEvent(ball, scoreboard))
    }
  }

  return events
}
