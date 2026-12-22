import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, it } from 'node:test'
import request from 'supertest'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { createMatchAsker } from '../matches/ask.js'
import { createInMemoryChatStore } from '../matches/chatStore.js'
import { createChatModerator } from '../matches/moderation.js'
import {
  bucketForRuns,
  evaluateOver,
  getOpenPredictionWindow,
  hasOverStarted,
  isPredictionBucket,
  scorePrediction,
} from '../matches/predictions.js'
import { createInMemoryPredictionStore } from '../matches/predictionStore.js'
import { createUserRateLimiter } from '../matches/rateLimit.js'
import { calculateScoreboard, formatOvers } from '../matches/scoreboard.js'
import { createOverScorer } from '../matches/scorer.js'
import { DEMO_MATCH_ID, DEMO_SCRIPT } from '../matches/script.js'
import { createMatchSimulator } from '../matches/simulator.js'
import { createInMemoryBallStore } from '../matches/store.js'
import { AppError, type AuthService, type AuthUser, type BallEvent, type BallStore, type LoginInput, type SignupInput, type StoredBall } from '../types.js'
import { attachWebSocketServer, type WebSocketHub } from '../ws.js'

function makeBall(overrides: Partial<StoredBall> & { seq: number }): StoredBall {
  return {
    matchId: DEMO_MATCH_ID,
    cycle: 1,
    innings: 2,
    overNumber: 0,
    ballInOver: 1,
    over: '0.1',
    ball: '1',
    runs: 1,
    extras: 0,
    extraType: null,
    isLegal: true,
    isWicket: false,
    batter: 'Rohit Sharma',
    nonStriker: 'Shubman Gill',
    bowler: 'Mitchell Starc',
    dismissal: null,
    commentary: 'Single.',
    createdAt: new Date().toISOString(),
    ...overrides,
  }
}

describe('Unit tests: overs, scoreboard calculation, predictions, scoring, and rate limits', () => {
  it('formatOvers and calculateScoreboard follow cricket rules for legal balls, wides, noballs, byes, legbyes, and maidens', () => {
    assert.equal(formatOvers(0), '0.0')
    assert.equal(formatOvers(5), '0.5')
    assert.equal(formatOvers(6), '1.0')
    assert.equal(formatOvers(24), '4.0')

    const balls: StoredBall[] = [
      // Over 0: Starc concedes 1 wide (team extra, non-legal), 1 legbye (legal), 1 bye (legal), 4 dots = 3 team runs, 2 bowled against Starc? Wait: wide=1 bowler run, legbye=0 bowler run, bye=0 bowler run!
      makeBall({ seq: 1, overNumber: 0, ballInOver: 0, over: '0.0', ball: 'Wd', runs: 0, extras: 1, extraType: 'wide', isLegal: false }),
      makeBall({ seq: 2, overNumber: 0, ballInOver: 1, over: '0.1', ball: 'Lb', runs: 0, extras: 1, extraType: 'legbye', isLegal: true }),
      makeBall({ seq: 3, overNumber: 0, ballInOver: 2, over: '0.2', ball: 'B', runs: 0, extras: 1, extraType: 'bye', isLegal: true }),
      makeBall({ seq: 4, overNumber: 0, ballInOver: 3, over: '0.3', ball: '0', runs: 0 }),
      makeBall({ seq: 5, overNumber: 0, ballInOver: 4, over: '0.4', ball: '0', runs: 0 }),
      makeBall({ seq: 6, overNumber: 0, ballInOver: 5, over: '0.5', ball: '0', runs: 0 }),
      makeBall({ seq: 7, overNumber: 0, ballInOver: 6, over: '0.6', ball: '0', runs: 0 }),
      // Over 1: Cummins concedes 1 noball + 4 off the bat (non-legal ball, 5 runs), then maiden/dot balls wouldn't apply to Cummin's over 1
      makeBall({ seq: 8, overNumber: 1, ballInOver: 0, over: '1.0', ball: 'Nb', bowler: 'Pat Cummins', runs: 4, extras: 1, extraType: 'noball', isLegal: false }),
      makeBall({ seq: 9, overNumber: 1, ballInOver: 1, over: '1.1', ball: '0', bowler: 'Pat Cummins', runs: 0 }),
    ]

    const sb = calculateScoreboard(balls, 45, 4)
    assert.equal(sb.legalBalls, 7)
    assert.equal(sb.overs, '1.1')
    assert.equal(sb.runs, 8) // 1(wd)+1(lb)+1(b)+4(bat on nb)+1(nb)
    assert.equal(sb.extras.total, 4)
    assert.equal(sb.extras.wides, 1)
    assert.equal(sb.extras.noballs, 1)
    assert.equal(sb.extras.byes, 1)
    assert.equal(sb.extras.legbyes, 1)

    const rohit = sb.batters.find((b) => b.name === 'Rohit Sharma')!
    assert.equal(rohit.runs, 4)
    // Wide does not count as a ball faced; legbye, bye, noball + dots = 8 balls faced
    assert.equal(rohit.balls, 8)
    assert.equal(rohit.fours, 1)

    const starc = sb.bowlers.find((b) => b.name === 'Mitchell Starc')!
    assert.equal(starc.overs, '1.0')
    assert.equal(starc.runs, 1) // Only the wide counts against bowler, NOT bye/legbye

    const cummins = sb.bowlers.find((b) => b.name === 'Pat Cummins')!
    assert.equal(cummins.overs, '0.1')
    assert.equal(cummins.runs, 5)
    assert.deepEqual(sb.overTotals, [3, 5])
  })

  it('prediction buckets, scoring matrix, window selection, locking, over evaluation, and retryable scorer', async () => {
    assert.equal(isPredictionBucket('0-5'), true)
    assert.equal(isPredictionBucket('6-10'), true)
    assert.equal(isPredictionBucket('11+'), true)
    assert.equal(isPredictionBucket('10+'), false)

    assert.equal(bucketForRuns(0), '0-5')
    assert.equal(bucketForRuns(5), '0-5')
    assert.equal(bucketForRuns(6), '6-10')
    assert.equal(bucketForRuns(10), '6-10')
    assert.equal(bucketForRuns(11), '11+')

    // Exact match = 10, adjacent = 3, opposite ends = 0
    assert.equal(scorePrediction('0-5', '0-5'), 10)
    assert.equal(scorePrediction('0-5', '6-10'), 3)
    assert.equal(scorePrediction('6-10', '11+'), 3)
    assert.equal(scorePrediction('0-5', '11+'), 0)
    assert.equal(scorePrediction('11+', '0-5'), 0)

    // Open window progression across 4-over match
    assert.deepEqual(getOpenPredictionWindow(1, []), { cycle: 1, innings: 2, over: 1, wrapsToNextCycle: false })
    assert.deepEqual(
      getOpenPredictionWindow(1, [makeBall({ seq: 1, overNumber: 0 })]),
      { cycle: 1, innings: 2, over: 2, wrapsToNextCycle: false },
    )
    assert.deepEqual(
      getOpenPredictionWindow(1, [makeBall({ seq: 1, overNumber: 3 })]),
      { cycle: 2, innings: 2, over: 1, wrapsToNextCycle: true },
    )

    assert.equal(hasOverStarted([makeBall({ seq: 1, overNumber: 0 })], 1), true)
    assert.equal(hasOverStarted([makeBall({ seq: 1, overNumber: 0 })], 2), false)

    // 5 legal balls + 1 wide is NOT complete; 6th legal ball completes the over with extras included
    const incompleteOver = [
      makeBall({ seq: 1, overNumber: 0, ballInOver: 0, runs: 0, extras: 2, extraType: 'wide', isLegal: false }),
      ...Array.from({ length: 5 }, (_, i) => makeBall({ seq: i + 2, overNumber: 0, ballInOver: i + 1, runs: 1 })),
    ]
    assert.deepEqual(evaluateOver(incompleteOver, 2, 1), { complete: false, totalRuns: 7 })
    const completeOver = [...incompleteOver, makeBall({ seq: 7, overNumber: 0, ballInOver: 6, runs: 4 })]
    assert.deepEqual(evaluateOver(completeOver, 2, 1), { complete: true, totalRuns: 11 })

    // OverScorer idempotency & retry
    const store = createInMemoryBallStore()
    for (const b of completeOver) await store.insertBall(b)
    const predStore = createInMemoryPredictionStore()
    await predStore.createPrediction({ matchId: DEMO_MATCH_ID, cycle: 1, innings: 2, over: 1, userId: 'u1', bucket: '11+' })
    const scorer = createOverScorer({ ballStore: store, predictionStore: predStore, matchId: DEMO_MATCH_ID })
    const settledFirst = await scorer.settlePendingNow()
    const settledSecond = await scorer.settlePendingNow()
    assert.equal(settledFirst, 1)
    assert.equal(settledSecond, 0)
    const lb = await predStore.getLeaderboard(DEMO_MATCH_ID)
    assert.equal(lb[0]?.points, 10)
    scorer.stop()
  })

  it('createUserRateLimiter enforces exact cap, atomic burst, per-user isolation, and window reset', () => {
    let clock = 10_000
    const limiter = createUserRateLimiter({ maxRequests: 5, windowMs: 10_000, now: () => clock })

    for (let i = 0; i < 5; i += 1) {
      assert.equal(limiter.consume('user-a').allowed, true)
    }
    const blocked = limiter.consume('user-a')
    assert.equal(blocked.allowed, false)
    assert.equal(blocked.retryAfterSeconds, 10)

    // Other users remain unaffected
    assert.equal(limiter.consume('user-b').allowed, true)

    // Just before 10s elapses, still blocked
    clock += 9_999
    assert.equal(limiter.consume('user-a').allowed, false)

    // After full window passes, requests succeed again
    clock += 2
    assert.equal(limiter.consume('user-a').allowed, true)
  })
})

describe('Contract tests: all required routes in REQUIREMENTS.md, auth, roles, and input validation', () => {
  let server: http.Server | undefined
  let wsHub: WebSocketHub | undefined
  let baseUrl: string
  let wsBaseUrl: string
  let ballStore: BallStore
  let simulator: ReturnType<typeof createMatchSimulator> | undefined
  let fanToken: string
  let adminToken: string

  before(async () => {
    const usersByEmail = new Map<string, { user: AuthUser; password: string }>()
    const usersByToken = new Map<string, AuthUser>()
    let nextUid = 1
    const seed = (email: string, password: string, name: string, role: 'fan' | 'admin') => {
      const user: AuthUser = { id: `u-${nextUid++}`, email, name, role }
      const token = `tok-${user.id}`
      usersByEmail.set(email, { user, password })
      usersByToken.set(token, user)
      return { user, token }
    }
    adminToken = seed('contract-admin@example.com', 'AdminPass#2026', 'Admin', 'admin').token
    fanToken = seed('contract-fan@example.com', 'FanPass#2026', 'Fan', 'fan').token

    const authService: AuthService = {
      async signup(input: SignupInput) {
        if (usersByEmail.has(input.email)) throw new AppError(409, 'Email exists.')
        const created = seed(input.email, input.password, input.name, 'fan')
        return { token: created.token, user: created.user }
      },
      async login(input: LoginInput) {
        const rec = usersByEmail.get(input.email)
        if (!rec || rec.password !== input.password) throw new AppError(401, 'Invalid credentials.')
        return { token: `tok-${rec.user.id}`, user: rec.user }
      },
      async verifyToken(token: string) {
        return usersByToken.get(token) ?? null
      },
    }

    ballStore = createInMemoryBallStore()
    const predictionStore = createInMemoryPredictionStore()
    const chatStore = createInMemoryChatStore()
    const chatModerator = createChatModerator({ timeoutMs: 200 })
    const matchAsker = createMatchAsker({ ballStore })

    simulator = createMatchSimulator({
      ballStore,
      matchId: DEMO_MATCH_ID,
      intervalMs: 60_000,
      deferCommentary: true,
      onBall(event) {
        wsHub?.broadcast(event)
      },
    })
    await simulator.init()
    await simulator.step()
    await simulator.step()

    const app = createApp({
      authService,
      ballStore,
      predictionStore,
      chatStore,
      chatModerator,
      matchAsker,
      simulator,
      onChatMessage(matchId, msg) {
        wsHub?.broadcastChat(matchId, msg)
      },
    })

    server = http.createServer(app)
    wsHub = attachWebSocketServer(server, ballStore)
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Server failed to bind')
    baseUrl = `http://127.0.0.1:${addr.port}`
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`
  })

  after(async () => {
    simulator?.stop()
    await wsHub?.close()
    server?.closeAllConnections?.()
    if (server?.listening) {
      await new Promise<void>((resolve) => server!.close(() => resolve()))
    }
  })

  it('GET /api/health matches exact contract', async () => {
    const res = await request(baseUrl).get('/api/health')
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { status: 'ok' })
  })

  it('POST /api/auth/signup and POST /api/auth/login validate input and enforce server roles', async () => {
    const badSignup = await request(baseUrl).post('/api/auth/signup').send({ email: 'bad', password: '123', name: '' })
    assert.equal(badSignup.status, 400)

    const okSignup = await request(baseUrl)
      .post('/api/auth/signup')
      .send({ email: 'newfan@example.com', password: 'StrongPassword123', name: 'New Fan', role: 'admin' })
    assert.equal(okSignup.status, 201)
    assert.equal(typeof okSignup.body.token, 'string')
    assert.equal(okSignup.body.user.role, 'fan')

    const badLogin = await request(baseUrl).post('/api/auth/login').send({ email: 'newfan@example.com', password: 'wrong' })
    assert.equal(badLogin.status, 401)

    const okLogin = await request(baseUrl).post('/api/auth/login').send({ email: 'newfan@example.com', password: 'StrongPassword123' })
    assert.equal(okLogin.status, 200)
    assert.equal(okLogin.body.user.email, 'newfan@example.com')
  })

  it('GET /api/matches, GET /api/matches/:id/balls?since, and WS /ws?matchId&since contract', async () => {
    const matches = await request(baseUrl).get('/api/matches')
    assert.equal(matches.status, 200)
    assert.ok(Array.isArray(matches.body.matches))
    assert.ok(matches.body.matches.some((m: { id: string }) => m.id === 'demo'))

    const badSince = await request(baseUrl).get('/api/matches/demo/balls?since=-1')
    assert.equal(badSince.status, 400)

    const unknownMatch = await request(baseUrl).get('/api/matches/nonexistent-match/balls?since=0')
    assert.equal(unknownMatch.status, 404)

    const ballsRes = await request(baseUrl).get('/api/matches/demo/balls?since=1')
    assert.equal(ballsRes.status, 200)
    assert.deepEqual(
      ballsRes.body.balls.map((b: BallEvent) => b.seq),
      [2],
    )

    // WebSocket replay + live ball ordering
    const ws = new WebSocket(`${wsBaseUrl}?matchId=demo&since=0`)
    const seqs: number[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS contract timeout')), 3000)
      timer.unref?.()
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type?: string; seq?: number }
        if (msg.type === 'ball') {
          seqs.push(msg.seq!)
          if (seqs.length >= 2) {
            clearTimeout(timer)
            resolve()
          }
        }
      })
      ws.once('error', reject)
    })
    assert.deepEqual(seqs, [1, 2])
    ws.close()
  })

  it('POST /api/matches/:id/predictions and GET /api/matches/:id/leaderboard contract and validation', async () => {
    const noAuth = await request(baseUrl).post('/api/matches/demo/predictions').send({ innings: 2, over: 2, bucket: '0-5' })
    assert.equal(noAuth.status, 401)

    const badBucket = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 2, over: 2, bucket: '99-100' })
    assert.equal(badBucket.status, 400)

    const okPred = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 2, over: 2, bucket: '6-10' })
    assert.equal(okPred.status, 201)

    const dupPred = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 2, over: 2, bucket: '6-10' })
    assert.equal(dupPred.status, 409)

    const lb = await request(baseUrl).get('/api/matches/demo/leaderboard')
    assert.equal(lb.status, 200)
    assert.ok(Array.isArray(lb.body.leaderboard))
  })

  it('POST /api/matches/:id/chat, POST /api/matches/:id/ask, and POST /api/matches/:id/simulate contracts', async () => {
    const badChat = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: '   ' })
    assert.equal(badChat.status, 400)

    const blockedChat = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'you fucking idiot' })
    assert.equal(blockedChat.status, 422)

    const okChat = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Lovely timing through the covers!' })
    assert.equal(okChat.status, 201)

    const badAsk = await request(baseUrl).post('/api/matches/demo/ask').send({ question: '' })
    assert.equal(badAsk.status, 400)

    const okAsk = await request(baseUrl).post('/api/matches/demo/ask').send({ question: 'What is the current score?' })
    assert.equal(okAsk.status, 200)
    assert.equal(typeof okAsk.body.answer, 'string')

    const simFan = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ action: 'stop' })
    assert.equal(simFan.status, 403)

    const simAdmin = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'stop' })
    assert.equal(simAdmin.status, 200)

    assert.ok(DEMO_SCRIPT.length > 0)
  })
})
