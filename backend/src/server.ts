import crypto from 'node:crypto'
import http from 'node:http'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { createMatchAsker } from './matches/ask.js'
import { createSupabaseChatStore } from './matches/chatStore.js'
import { createCommentaryGenerator, createCommentaryWorker } from './matches/commentary.js'
import { createSupabaseCommentaryStore } from './matches/commentaryStore.js'
import { createLiveCricketFeed } from './matches/cricketFeed.js'
import { createInningsSummaryWorker, createSupabaseSummaryStore } from './matches/inningsSummary.js'
import { createRedisProducerLock, createSupabaseProducerLock, type ProducerLock } from './matches/producerLock.js'
import { createRedisPubSub, type PubSubBus } from './matches/pubsub.js'
import { buildDemoMatchSummary } from './matches/scoreboard.js'
import { createChatModerator } from './matches/moderation.js'
import { createSupabasePredictionStore } from './matches/predictionStore.js'
import { createUserRateLimiter } from './matches/rateLimit.js'
import { createOverScorer } from './matches/scorer.js'
import { DEMO_MATCH_ID } from './matches/script.js'
import { createMatchSimulator } from './matches/simulator.js'
import { createSupabaseBallStore } from './matches/store.js'
import { createSupabaseAuthService } from './supabase.js'
import { attachWebSocketServer, type WebSocketHub } from './ws.js'

const config = loadConfig()
const authService = createSupabaseAuthService(config)
const ballStore = createSupabaseBallStore(config)
const predictionStore = createSupabasePredictionStore(config)
const chatStore = createSupabaseChatStore(config)
const commentaryStore = createSupabaseCommentaryStore(config)
const summaryStore = createSupabaseSummaryStore(config)
const cricketFeed = createLiveCricketFeed({
  apiKeys: config.cricketApiKeys,
  cacheTtlMs: config.cricketCacheTtlMs,
  dailyCap: config.cricketDailyCap,
})
const chatModerator = createChatModerator({
  groqApiKey: config.groqApiKey,
  geminiApiKey: config.geminiApiKey,
  groqModel: config.groqModel,
  geminiModel: config.geminiModel,
})
const chatRateLimiter = createUserRateLimiter({ maxRequests: 5, windowMs: 10_000 })
const matchAsker = createMatchAsker({
  ballStore,
  groqApiKey: config.groqApiKey,
  geminiApiKey: config.geminiApiKey,
  groqModel: config.groqModel,
  geminiModel: config.geminiModel,
})
const askRateLimiter = createUserRateLimiter({ maxRequests: 6, windowMs: 10_000 })

let wsHub: WebSocketHub | null = null

const commentaryGenerator = createCommentaryGenerator({
  groqApiKey: config.groqApiKey,
  geminiApiKey: config.geminiApiKey,
  groqModel: config.groqModel,
  geminiModel: config.geminiModel,
})

const commentaryWorker = createCommentaryWorker({
  ballStore,
  commentaryStore,
  generator: commentaryGenerator,
  matchId: DEMO_MATCH_ID,
  dailyCap: config.commentaryDailyCap,
  onCommentary(matchId, payload) {
    wsHub?.broadcastCommentary(matchId, payload)
  },
})

const summaryWorker = createInningsSummaryWorker({
  ballStore,
  summaryStore,
  groqApiKey: config.groqApiKey,
  geminiApiKey: config.geminiApiKey,
  groqModel: config.groqModel,
  geminiModel: config.geminiModel,
  dailyCap: config.summaryDailyCap,
  onSummary(matchId, summary) {
    wsHub?.broadcastSummary(matchId, summary)
  },
})

const scorer = config.simulatorEnabled
  ? createOverScorer({
      ballStore,
      predictionStore,
      matchId: DEMO_MATCH_ID,
      onSettled(matchId) {
        wsHub?.broadcastLeaderboard(matchId)
      },
    })
  : undefined

const instanceId = crypto.randomUUID()
let activeLock: ProducerLock | undefined

const RETAINED_DEMO_CYCLES = 20
let lastPrunedMinCycle = 0

async function pruneRolledDemoHistory(currentCycle: number): Promise<void> {
  const targetKeepCycle = currentCycle - RETAINED_DEMO_CYCLES + 1
  if (targetKeepCycle <= 1 || targetKeepCycle <= lastPrunedMinCycle || !ballStore.pruneOldCycles) return
  const unsettled = await predictionStore.getUnsettledOvers(DEMO_MATCH_ID).catch(() => [])
  const minUnsettledCycle = unsettled.reduce(
    (min, item) => (item.cycle < min ? item.cycle : min),
    targetKeepCycle,
  )
  const safeKeepCycle = Math.min(targetKeepCycle, minUnsettledCycle)
  if (safeKeepCycle <= 1 || safeKeepCycle <= lastPrunedMinCycle) return
  const removed = await ballStore.pruneOldCycles(DEMO_MATCH_ID, safeKeepCycle)
  lastPrunedMinCycle = safeKeepCycle
  wsHub?.pruneReplayCacheBeforeCycle(DEMO_MATCH_ID, safeKeepCycle)
  if (removed > 0) {
    console.log(`Pruned ${removed} old demo deliveries before cycle ${safeKeepCycle} (retaining ${RETAINED_DEMO_CYCLES} rolling cycles).`)
  }
}

const simulator = config.simulatorEnabled
  ? createMatchSimulator({
      ballStore,
      matchId: DEMO_MATCH_ID,
      intervalMs: 2550,
      deferCommentary: true,
      producerLock: {
        kind: 'supabase',
        ownerId: instanceId,
        acquireOrRenew: () => (activeLock ? activeLock.acquireOrRenew() : Promise.resolve(true)),
        release: () => (activeLock ? activeLock.release() : Promise.resolve()),
      },
      onBall(event) {
        wsHub?.broadcast(event)
      },
      onAfterBall(event, cycleBalls) {
        scorer?.scheduleSettle(event, cycleBalls)
        commentaryWorker.scheduleCommentary(event)
        summaryWorker.maybeGenerateForBall(event, cycleBalls)
        if (event.overNumber === 0 && event.ballInOver === 1 && event.cycle > RETAINED_DEMO_CYCLES) {
          void pruneRolledDemoHistory(event.cycle).catch((error) => {
            console.warn('Rolling demo history prune skipped:', error)
          })
        }
      },
    })
  : undefined

const app = createApp({
  authService,
  ballStore,
  predictionStore,
  chatStore,
  chatModerator,
  chatRateLimiter,
  matchAsker,
  askRateLimiter,
  commentaryWorker,
  summaryWorker,
  cricketFeed,
  onChatMessage(matchId, message) {
    wsHub?.broadcastChat(matchId, message)
  },
  simulator,
  simulatorEnabled: config.simulatorEnabled,
  allowedOrigins: config.frontendOrigins,
  getWsMetrics: () => wsHub?.getFanoutMetrics(),
})
const server = http.createServer(app)

async function start(): Promise<void> {
  let pubsub: PubSubBus | undefined
  if (config.redisUrl) {
    try {
      pubsub = await createRedisPubSub(config.redisUrl)
      console.log('Connected to Redis Pub/Sub for cross-instance WebSocket scaling.')
    } catch (error) {
      console.warn('Redis Pub/Sub unavailable, continuing in single-instance WebSocket mode:', error)
    }
  }
  activeLock = pubsub?.redisClient
    ? createRedisProducerLock(pubsub.redisClient, DEMO_MATCH_ID, instanceId)
    : createSupabaseProducerLock(config, DEMO_MATCH_ID, instanceId)
  wsHub = attachWebSocketServer(server, ballStore, {
    pubsub,
    allowedOrigins: config.frontendOrigins,
  })

  let cricketFeedTimer: ReturnType<typeof setInterval> | undefined
  let shuttingDown = false

  const shutdown = (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`Received ${signal}; shutting down Krikbuzz Live cleanly...`)
    const failsafe = setTimeout(() => {
      console.warn('Graceful shutdown timed out; forcing exit.')
      process.exit(1)
    }, 5000)
    failsafe.unref?.()

    if (cricketFeedTimer) clearInterval(cricketFeedTimer)
    simulator?.stop()

    void (async () => {
      try {
        await activeLock?.release()
        await wsHub?.close()
        await pubsub?.close()
      } catch (err) {
        console.warn('Error during resource cleanup:', err)
      } finally {
        server.close(() => {
          clearTimeout(failsafe)
          process.exit(0)
        })
        server.closeIdleConnections?.()
      }
    })()
  }
  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))

  await commentaryWorker.init()

  if (simulator && scorer) {
    await simulator.init()

    // Settle any overs that completed before a restart without double-counting.
    await scorer.settlePendingNow()

    // Seed an initial ball on a fresh database so clients immediately see live scoreboard data.
    const current = await ballStore.getCurrentCycleBalls(DEMO_MATCH_ID)
    if (current.balls.length === 0) {
      await simulator.step()
    } else if (current.cycle > RETAINED_DEMO_CYCLES) {
      await pruneRolledDemoHistory(current.cycle)
    }

    simulator.start()
  } else {
    console.log('Simulator disabled (SIMULATOR_ENABLED=false); skipping background simulation.')
  }

  if (config.cricketApiKeys.length > 0) {
    let lastFingerprint = ''
    cricketFeedTimer = setInterval(async () => {
      if (!wsHub || wsHub.clientCount() === 0) return
      const currentMeta = cricketFeed.getMeta()
      // Only poll CricAPI automatically when viewers are connected and either initial load
      // hasn't run yet or at least one live match is active (and never while rate-limited).
      if (currentMeta.rateLimited) return
      if (currentMeta.lastUpdatedAt !== null && !currentMeta.hasLiveMatches) return

      try {
        const liveMatches = await cricketFeed.getMatches()
        const nextMeta = cricketFeed.getMeta()
        const fingerprint = [
          nextMeta.state,
          nextMeta.error ?? '',
          ...liveMatches.map((m) => `${m.id}:${m.type}:${m.sa}:${m.sb}:${m.status}`),
        ].join('|')
        if (fingerprint === lastFingerprint) return
        lastFingerprint = fingerprint
        const current = await ballStore.getCurrentCycleBalls(DEMO_MATCH_ID)
        const demoMatch = {
          ...buildDemoMatchSummary(current.balls, current.lastSeq, current.cycle),
          simulatorRunning: Boolean(simulator?.isRunning()),
          simulatorEnabled: config.simulatorEnabled,
        }
        wsHub.broadcastMatches([demoMatch, ...liveMatches], nextMeta)
      } catch (error) {
        console.warn('Live cricket push refresh failed:', error)
      }
    }, config.cricketCacheTtlMs)
    cricketFeedTimer.unref?.()
  }

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`Krikbuzz Live server listening on port ${config.port}`)
  })
}

start().catch((error) => {
  console.error('Failed to start server:', error)
  process.exit(1)
})
