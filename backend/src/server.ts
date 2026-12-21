import http from 'node:http'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { createMatchAsker } from './matches/ask.js'
import { createSupabaseChatStore } from './matches/chatStore.js'
import { createCommentaryGenerator, createCommentaryWorker } from './matches/commentary.js'
import { createSupabaseCommentaryStore } from './matches/commentaryStore.js'
import { createLiveCricketFeed } from './matches/cricketFeed.js'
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
const cricketFeed = createLiveCricketFeed({
  apiKey: config.cricketApiKey,
  cacheTtlMs: config.cricketCacheTtlMs,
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

const simulator = config.simulatorEnabled
  ? createMatchSimulator({
      ballStore,
      matchId: DEMO_MATCH_ID,
      intervalMs: 2500,
      deferCommentary: true,
      onBall(event) {
        wsHub?.broadcast(event)
      },
      onAfterBall(event, cycleBalls) {
        scorer?.scheduleSettle(event, cycleBalls)
        commentaryWorker.scheduleCommentary(event)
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
  cricketFeed,
  onChatMessage(matchId, message) {
    wsHub?.broadcastChat(matchId, message)
  },
  simulator,
  simulatorEnabled: config.simulatorEnabled,
})
const server = http.createServer(app)
wsHub = attachWebSocketServer(server, ballStore)

async function start(): Promise<void> {
  await commentaryWorker.init()

  if (simulator && scorer) {
    await simulator.init()

    // Settle any overs that completed before a restart without double-counting.
    await scorer.settlePendingNow()

    // Seed an initial ball on a fresh database so clients immediately see live scoreboard data.
    const current = await ballStore.getCurrentCycleBalls(DEMO_MATCH_ID)
    if (current.balls.length === 0) {
      await simulator.step()
    }

    simulator.start()
  } else {
    console.log('Simulator disabled (SIMULATOR_ENABLED=false); skipping background simulation.')
  }

  server.listen(config.port, () => {
    console.log(`Krikbuzz Live server listening on port ${config.port}`)
  })
}

start().catch((error) => {
  console.error('Failed to start server:', error)
  process.exit(1)
})
