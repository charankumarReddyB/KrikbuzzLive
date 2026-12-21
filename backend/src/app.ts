import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import { createMatchAsker } from './matches/ask.js'
import { createInMemoryChatStore } from './matches/chatStore.js'
import type { CommentaryWorker } from './matches/commentary.js'
import type { LiveCricketFeed } from './matches/cricketFeed.js'
import { createChatModerator } from './matches/moderation.js'
import { createInMemoryPredictionStore } from './matches/predictionStore.js'
import { createUserRateLimiter, type UserRateLimiter } from './matches/rateLimit.js'
import type { MatchSimulator } from './matches/simulator.js'
import { createInMemoryBallStore } from './matches/store.js'
import { createAuthRouter } from './routes/auth.js'
import { createMatchesRouter } from './routes/matches.js'
import {
  AppError,
  type AuthService,
  type BallStore,
  type ChatMessage,
  type ChatModerator,
  type ChatStore,
  type MatchAsker,
  type PredictionStore,
} from './types.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist')

export interface CreateAppOptions {
  authService: AuthService
  ballStore?: BallStore
  predictionStore?: PredictionStore
  chatStore?: ChatStore
  chatModerator?: ChatModerator
  chatRateLimiter?: UserRateLimiter
  matchAsker?: MatchAsker
  askRateLimiter?: UserRateLimiter
  commentaryWorker?: CommentaryWorker
  cricketFeed?: LiveCricketFeed
  onChatMessage?: (matchId: string, message: ChatMessage) => void
  simulator?: MatchSimulator
  simulatorEnabled?: boolean
  frontendDistPath?: string
}

export function createApp({
  authService,
  ballStore = createInMemoryBallStore(),
  predictionStore = createInMemoryPredictionStore(),
  chatStore = createInMemoryChatStore(),
  chatModerator = createChatModerator(),
  chatRateLimiter = createUserRateLimiter(),
  matchAsker = createMatchAsker({ ballStore }),
  askRateLimiter = createUserRateLimiter({ maxRequests: 6, windowMs: 10_000 }),
  commentaryWorker,
  cricketFeed,
  onChatMessage,
  simulator,
  simulatorEnabled = true,
  frontendDistPath = DEFAULT_FRONTEND_DIST,
}: CreateAppOptions): Express {
  const app = express()

  app.disable('x-powered-by')
  app.use(express.json({ limit: '100kb' }))

  app.get('/api/health', (_req: Request, res: Response): void => {
    res.status(200).json({ status: 'ok' })
  })

  app.use('/api/auth', createAuthRouter(authService))
  app.use(
    '/api/matches',
    createMatchesRouter({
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
      onChatMessage,
      simulator,
      simulatorEnabled,
    }),
  )

  // Always return JSON for unknown /api routes instead of falling through to index.html.
  app.use('/api', (_req: Request, res: Response): void => {
    res.status(404).json({ error: 'API route not found.' })
  })

  const indexPath = path.join(frontendDistPath, 'index.html')
  if (fs.existsSync(frontendDistPath)) {
    app.use(express.static(frontendDistPath))
  }

  app.use((req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'GET' && fs.existsSync(indexPath)) {
      res.sendFile(indexPath)
      return
    }
    next()
  })

  app.use((_req: Request, res: Response): void => {
    res.status(404).json({ error: 'Not found.' })
  })

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (
      error instanceof SyntaxError &&
      'status' in error &&
      (error as { status?: number }).status === 400
    ) {
      res.status(400).json({ error: 'Invalid JSON request body.' })
      return
    }

    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message })
      return
    }

    console.error('Unhandled server error:', error)
    res.status(500).json({ error: 'Internal server error.' })
  })

  return app
}
