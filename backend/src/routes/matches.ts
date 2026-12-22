import { Router, type NextFunction, type Request, type Response } from 'express'
import { buildBallEventsSince } from '../matches/events.js'
import {
  DEMO_PREDICTION_INNINGS,
  getOpenPredictionWindow,
  hasOverStarted,
  isPredictionBucket,
} from '../matches/predictions.js'
import {
  KNOWN_MATCH_IDS,
  STATIC_MATCHES,
  buildDemoMatchSummary,
} from '../matches/scoreboard.js'
import { DEMO_MATCH_ID, DEMO_TOTAL_OVERS } from '../matches/script.js'
import type { CommentaryWorker } from '../matches/commentary.js'
import type { LiveCricketFeed } from '../matches/cricketFeed.js'
import type { InningsSummaryWorker } from '../matches/inningsSummary.js'
import type { UserRateLimiter } from '../matches/rateLimit.js'
import type { MatchSimulator } from '../matches/simulator.js'
import { createOptionalAuth, createRequireAuth, requireRole } from '../middleware/auth.js'
import type {
  AuthService,
  BallStore,
  ChatMessage,
  ChatModerator,
  ChatStore,
  MatchAsker,
  PredictionStore,
  WsFanoutMetrics,
} from '../types.js'

const MAX_CHAT_LENGTH = 280
const MAX_QUESTION_LENGTH = 300

export interface MatchesRouterOptions {
  authService: AuthService
  ballStore: BallStore
  predictionStore: PredictionStore
  chatStore: ChatStore
  chatModerator: ChatModerator
  chatRateLimiter: UserRateLimiter
  matchAsker: MatchAsker
  askRateLimiter: UserRateLimiter
  commentaryWorker?: CommentaryWorker
  summaryWorker?: InningsSummaryWorker
  cricketFeed?: LiveCricketFeed
  onChatMessage?: (matchId: string, message: ChatMessage) => void
  simulator?: MatchSimulator
  simulatorEnabled?: boolean
  getWsMetrics?: () => WsFanoutMetrics | undefined
  externalFeedWaitMs?: number
}

export function createMatchesRouter({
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
  onChatMessage,
  simulator,
  simulatorEnabled = true,
  getWsMetrics,
  externalFeedWaitMs = 250,
}: MatchesRouterOptions): Router {
  const router = Router()
  const requireAuth = createRequireAuth(authService)
  const optionalAuth = createOptionalAuth(authService)
  const isKnownMatch = (matchId: string) =>
    KNOWN_MATCH_IDS.has(matchId) || Boolean(cricketFeed?.hasMatch(matchId))

  router.get('/', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true'
      const resolveLiveMatches = async () => {
        if (!cricketFeed) return []
        const pending = cricketFeed.getMatches({ forceRefresh })
        let timer: ReturnType<typeof setTimeout> | undefined
        const timedOut = Symbol('timeout')
        const outcome = await Promise.race([
          pending,
          new Promise<typeof timedOut>((resolve) => {
            timer = setTimeout(() => resolve(timedOut), externalFeedWaitMs)
            timer.unref?.()
          }),
        ])
        if (timer) clearTimeout(timer)
        if (outcome === timedOut) {
          // Keep shared in-flight request running in background; serve cached or fallback matches immediately.
          void pending.catch(() => [])
          return cricketFeed.getCachedMatches()
        }
        return outcome
      }

      const [current, liveMatches] = await Promise.all([
        ballStore.getCurrentCycleBalls(DEMO_MATCH_ID),
        resolveLiveMatches(),
      ])
      const demoMatch = {
        ...buildDemoMatchSummary(current.balls, current.lastSeq, current.cycle),
        simulatorRunning: Boolean(simulator?.isRunning()),
        simulatorEnabled,
      }
      const commentaryUsage = commentaryWorker ? await commentaryWorker.getUsage() : undefined
      const feedMeta = cricketFeed ? cricketFeed.getMeta() : undefined
      const wsMetrics = getWsMetrics?.()
      const extraMatches = liveMatches.length > 0 ? liveMatches : STATIC_MATCHES
      res.status(200).json({
        matches: [demoMatch, ...extraMatches],
        ...(commentaryUsage ? { commentaryUsage } : {}),
        ...(feedMeta ? { feedMeta } : {}),
        ...(wsMetrics && wsMetrics.recentBroadcasts.length > 0 ? { wsMetrics } : {}),
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/:id/summary', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const matchId = req.params.id
      if (!isKnownMatch(matchId)) {
        res.status(404).json({ error: 'Match not found.' })
        return
      }
      const summary = summaryWorker ? await summaryWorker.getLatest(matchId) : null
      res.status(200).json({ summary })
    } catch (error) {
      next(error)
    }
  })

  router.get('/:id/balls', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const matchId = req.params.id
      if (!isKnownMatch(matchId)) {
        res.status(404).json({ error: 'Match not found.' })
        return
      }

      const rawSince = req.query.since
      let since = 0
      if (rawSince !== undefined && rawSince !== '') {
        const parsed = Number(rawSince)
        if (!Number.isInteger(parsed) || parsed < 0) {
          res.status(400).json({ error: 'Query parameter since must be a non-negative integer.' })
          return
        }
        since = parsed
      }

      const balls = await buildBallEventsSince(ballStore, matchId, since)
      res.status(200).json({ balls })
    } catch (error) {
      next(error)
    }
  })

  router.post(
    '/:id/predictions',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const matchId = req.params.id
        if (!KNOWN_MATCH_IDS.has(matchId)) {
          res.status(404).json({ error: 'Match not found.' })
          return
        }
        if (matchId !== DEMO_MATCH_ID) {
          res.status(400).json({ error: 'Predictions are only open for the live demo match.' })
          return
        }

        const body = (req.body ?? {}) as Record<string, unknown>
        const innings = body.innings
        const over = body.over
        const bucket = body.bucket

        if (typeof innings !== 'number' || !Number.isInteger(innings) || innings !== DEMO_PREDICTION_INNINGS) {
          res.status(400).json({ error: `innings must be ${DEMO_PREDICTION_INNINGS} for the live chase.` })
          return
        }

        if (typeof over !== 'number' || !Number.isInteger(over) || over < 1 || over > DEMO_TOTAL_OVERS) {
          res.status(400).json({ error: `over must be an integer between 1 and ${DEMO_TOTAL_OVERS}.` })
          return
        }

        if (!isPredictionBucket(bucket)) {
          res.status(400).json({ error: 'bucket must be "0-5", "6-10", or "11+".' })
          return
        }

        const current = await ballStore.getCurrentCycleBalls(matchId)
        const openWindow = getOpenPredictionWindow(current.cycle, current.balls)

        // Enforce server-side locking based on both stored balls and any in-flight over start
        // on the simulator (never trust client clock).
        if (
          (!openWindow.wrapsToNextCycle && hasOverStarted(current.balls, over)) ||
          simulator?.isOverStarted(openWindow.cycle, over)
        ) {
          res.status(409).json({ error: `Over ${over} has already started; predictions are locked.` })
          return
        }

        if (over !== openWindow.over) {
          if (openWindow.wrapsToNextCycle) {
            res.status(409).json({
              error: `Over ${over} of the current cycle has already started; only next cycle Over ${openWindow.over} is open.`,
            })
            return
          }
          res.status(400).json({
            error: `You can only predict the next over (Over ${openWindow.over}).`,
          })
          return
        }

        const prediction = await predictionStore.createPrediction({
          matchId,
          cycle: openWindow.cycle,
          innings,
          over,
          userId: req.user!.id,
          bucket,
        })

        res.status(201).json({ prediction, openWindow })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get(
    '/:id/leaderboard',
    optionalAuth,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const matchId = req.params.id
        if (!KNOWN_MATCH_IDS.has(matchId)) {
          res.status(404).json({ error: 'Match not found.' })
          return
        }

        const [leaderboard, current] = await Promise.all([
          predictionStore.getLeaderboard(matchId),
          ballStore.getCurrentCycleBalls(matchId),
        ])
        const openWindow = getOpenPredictionWindow(current.cycle, current.balls)

        if (req.user) {
          const myPredictions = await predictionStore.listUserPredictions(matchId, req.user.id, 12)
          res.status(200).json({ leaderboard, openWindow, myPredictions })
          return
        }

        res.status(200).json({ leaderboard, openWindow })
      } catch (error) {
        next(error)
      }
    },
  )

  router.get('/:id/chat', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const matchId = req.params.id
      if (!KNOWN_MATCH_IDS.has(matchId)) {
        res.status(404).json({ error: 'Match not found.' })
        return
      }

      const messages = await chatStore.listRecentMessages(matchId, 50)
      res.status(200).json({ messages })
    } catch (error) {
      next(error)
    }
  })

  router.post(
    '/:id/chat',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const matchId = req.params.id
        if (!KNOWN_MATCH_IDS.has(matchId)) {
          res.status(404).json({ error: 'Match not found.' })
          return
        }

        const body = (req.body ?? {}) as Record<string, unknown>
        const rawText = typeof body.text === 'string' ? body.text.trim() : ''
        if (!rawText) {
          res.status(400).json({ error: 'Message text is required.' })
          return
        }
        if (rawText.length > MAX_CHAT_LENGTH) {
          res.status(400).json({ error: `Message must be ${MAX_CHAT_LENGTH} characters or fewer.` })
          return
        }

        const rateDecision = chatRateLimiter.consume(req.user!.id)
        if (!rateDecision.allowed) {
          res.setHeader('Retry-After', String(rateDecision.retryAfterSeconds))
          res.status(429).json({
            error: `You're posting too quickly (limit 5 messages per 10 seconds). Try again in ${rateDecision.retryAfterSeconds}s.`,
          })
          return
        }

        const verdict = await chatModerator.moderate(rawText)
        if (!verdict.allowed) {
          res.status(422).json({
            error: "That message wasn't posted because it violates community guidelines.",
          })
          return
        }

        const message = await chatStore.insertMessage({
          matchId,
          userId: req.user!.id,
          authorName: req.user!.name,
          text: rawText,
        })

        onChatMessage?.(matchId, message)
        res.status(201).json({ message })
      } catch (error) {
        next(error)
      }
    },
  )

  router.post(
    '/:id/ask',
    optionalAuth,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const matchId = req.params.id
        if (!KNOWN_MATCH_IDS.has(matchId)) {
          res.status(404).json({ error: 'Match not found.' })
          return
        }
        if (matchId !== DEMO_MATCH_ID) {
          res.status(400).json({ error: 'Ask the Match is only available for the live demo match.' })
          return
        }

        const body = (req.body ?? {}) as Record<string, unknown>
        const question = typeof body.question === 'string' ? body.question.trim() : ''
        if (!question) {
          res.status(400).json({ error: 'Question is required.' })
          return
        }
        if (question.length > MAX_QUESTION_LENGTH) {
          res.status(400).json({ error: `Question must be ${MAX_QUESTION_LENGTH} characters or fewer.` })
          return
        }

        const rateKey = req.user?.id ?? req.ip ?? 'anonymous'
        const rateDecision = askRateLimiter.consume(rateKey)
        if (!rateDecision.allowed) {
          res.setHeader('Retry-After', String(rateDecision.retryAfterSeconds))
          res.status(429).json({
            error: `Too many questions. Try again in ${rateDecision.retryAfterSeconds}s.`,
          })
          return
        }

        const result = await matchAsker.ask(matchId, question)
        res.status(200).json({ answer: result.answer })
      } catch (error) {
        next(error)
      }
    },
  )

  router.post('/:id/simulate', requireAuth, requireRole('admin'), (req: Request, res: Response): void => {
    const matchId = req.params.id
    const body = (req.body ?? {}) as Record<string, unknown>
    const action = body.action

    if (action !== undefined && action !== 'start' && action !== 'stop') {
      res.status(400).json({ error: "If provided, action must be 'start' or 'stop'." })
      return
    }

    if (matchId === DEMO_MATCH_ID) {
      if (!simulatorEnabled) {
        res.status(409).json({ error: 'Simulator is disabled on this instance (SIMULATOR_ENABLED=false).' })
        return
      }
      if (simulator) {
        if (action === 'stop') {
          simulator.stop()
        } else {
          simulator.start()
        }
        res.status(200).json({
          status: action === 'stop' ? 'stopped' : 'started',
          matchId,
          action: action ?? null,
          running: simulator.isRunning(),
        })
        return
      }
    }

    res.status(200).json({
      status: 'placeholder',
      matchId,
      action: action ?? null,
      message: 'Simulation is only active for the demo match.',
    })
  })

  return router
}
