import type { BallEvent, BallStore, StoredBall } from '../types.js'
import type { ProducerLock } from './producerLock.js'
import { calculateScoreboard, toBallEvent } from './scoreboard.js'
import { DEMO_MATCH_ID, DEMO_SCRIPT } from './script.js'

export interface SimulatorClock {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void
}

export interface MatchSimulatorOptions {
  ballStore: BallStore
  matchId?: string
  intervalMs?: number
  deferCommentary?: boolean
  producerLock?: ProducerLock
  clock?: SimulatorClock
  onBall?: (event: BallEvent) => void
  onAfterBall?: (event: BallEvent, cycleBalls: readonly StoredBall[]) => void
}

export interface MatchSimulator {
  init(): Promise<void>
  step(): Promise<BallEvent>
  tryStep(): Promise<BallEvent | null>
  start(): void
  stop(): void
  isRunning(): boolean
  isLeader(): boolean
  isOverStarted(cycle: number, over: number): boolean
}

export function createMatchSimulator({
  ballStore,
  matchId = DEMO_MATCH_ID,
  intervalMs = 2500,
  deferCommentary = false,
  producerLock,
  clock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
  },
  onBall,
  onAfterBall,
}: MatchSimulatorOptions): MatchSimulator {
  let cycle = 1
  let nextIndex = 0
  let cycleBalls: StoredBall[] = []
  let initialized = false
  let stepping = false
  let leader = !producerLock
  let running = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let nextTickAt = 0
  let inFlightOver: { cycle: number; over: number } | null = null
  let pendingRelease: Promise<void> | null = null

  async function ensureInitialized(): Promise<void> {
    if (initialized) return
    const current = await ballStore.getCurrentCycleBalls(matchId)
    if (current.balls.length === 0) {
      cycle = 1
      nextIndex = 0
      cycleBalls = []
    } else if (current.balls.length >= DEMO_SCRIPT.length) {
      cycle = current.cycle + 1
      nextIndex = 0
      cycleBalls = []
    } else {
      cycle = current.cycle
      nextIndex = current.balls.length
      cycleBalls = [...current.balls]
    }
    initialized = true
  }

  async function tryStep(): Promise<BallEvent | null> {
    if (pendingRelease) {
      await pendingRelease
    }
    if (producerLock) {
      const held = await producerLock.acquireOrRenew()
      if (!held) {
        // Standby instance must reload DB state before ever stepping after leadership handoff.
        leader = false
        initialized = false
        return null
      }
      leader = true
    }

    await ensureInitialized()

    const template = DEMO_SCRIPT[nextIndex]
    const activeCycle = cycle
    const activeOver = template.overNumber + 1

    // Mark the over as started BEFORE awaiting DB insert so predictions sent
    // at the exact moment an over begins are immediately rejected as late.
    inFlightOver = { cycle: activeCycle, over: activeOver }

    let stored: StoredBall
    try {
      stored = await ballStore.insertBall({
        ...template,
        commentary: deferCommentary ? '' : template.commentary,
        matchId,
        cycle: activeCycle,
      })
    } finally {
      inFlightOver = null
    }

    cycleBalls.push(stored)
    const snapshotBalls = [...cycleBalls]
    const scoreboard = calculateScoreboard(cycleBalls)
    const event = toBallEvent(stored, scoreboard)

    nextIndex += 1
    if (nextIndex >= DEMO_SCRIPT.length) {
      nextIndex = 0
      cycle += 1
      cycleBalls = []
    }

    // Broadcast ball immediately; run any downstream work (such as scoring) separately after.
    onBall?.(event)
    onAfterBall?.(event, snapshotBalls)
    return event
  }

  async function step(): Promise<BallEvent> {
    const event = await tryStep()
    if (!event) {
      throw new Error('Simulator producer lock is currently held by another instance.')
    }
    return event
  }

  function scheduleNext(): void {
    if (!running || timer) return
    const now = clock.now()
    if (nextTickAt === 0) {
      nextTickAt = now + intervalMs
    }
    const delayMs = Math.max(5, nextTickAt - now)
    timer = clock.setTimeout(() => {
      timer = null
      if (!running || stepping) return
      stepping = true
      nextTickAt += intervalMs
      const tickNow = clock.now()
      if (nextTickAt < tickNow - intervalMs) {
        // After a long stall, catch up smoothly without queuing an unbounded burst.
        nextTickAt = tickNow
      }
      tryStep()
        .catch((error) => {
          console.error('Simulator step failed:', error)
        })
        .finally(() => {
          stepping = false
          if (running) {
            scheduleNext()
          }
        })
    }, delayMs)
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      ;(timer as { unref: () => void }).unref()
    }
  }

  function start(): void {
    if (running) return
    running = true
    nextTickAt = 0
    scheduleNext()
  }

  function stop(): void {
    running = false
    nextTickAt = 0
    if (timer) {
      clock.clearTimeout(timer)
      timer = null
    }
    if (producerLock) {
      pendingRelease = producerLock
        .release()
        .catch(() => undefined)
        .finally(() => {
          pendingRelease = null
        })
    }
    leader = false
  }

  function isOverStarted(targetCycle: number, over: number): boolean {
    if (
      inFlightOver &&
      (inFlightOver.cycle > targetCycle ||
        (inFlightOver.cycle === targetCycle && inFlightOver.over >= over))
    ) {
      return true
    }

    if (!initialized) return false
    if (cycle > targetCycle) return true
    if (cycle < targetCycle) return false
    return cycleBalls.some((b) => b.overNumber === over - 1)
  }

  return {
    init: ensureInitialized,
    step,
    tryStep,
    start,
    stop,
    isRunning: () => running,
    isLeader: () => leader,
    isOverStarted,
  }
}
