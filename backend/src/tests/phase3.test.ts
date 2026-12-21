import assert from 'node:assert/strict'
import http from 'node:http'
import { describe, it } from 'node:test'
import request from 'supertest'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { createInMemoryPredictionStore } from '../matches/predictionStore.js'
import { scorePrediction, settlePendingCompletedOvers } from '../matches/predictions.js'
import { createOverScorer } from '../matches/scorer.js'
import { DEMO_MATCH_ID, DEMO_SCRIPT } from '../matches/script.js'
import { createMatchSimulator } from '../matches/simulator.js'
import { createInMemoryBallStore } from '../matches/store.js'
import type { AuthService, AuthUser, BallStore, PredictionRecord, PredictionStore } from '../types.js'
import { attachWebSocketServer } from '../ws.js'

function createMultiFanAuth(): {
  service: AuthService
  tokens: { fanA: string; fanB: string; fanC: string }
  names: Map<string, string>
} {
  const users = new Map<string, AuthUser>([
    ['token-a', { id: 'fan-a', email: 'a@example.com', name: 'Alice Fan', role: 'fan' }],
    ['token-b', { id: 'fan-b', email: 'b@example.com', name: 'Bob Fan', role: 'fan' }],
    ['token-c', { id: 'fan-c', email: 'c@example.com', name: 'Charlie Fan', role: 'fan' }],
  ])

  const names = new Map<string, string>(
    Array.from(users.values()).map((u) => [u.id, u.name]),
  )

  return {
    tokens: { fanA: 'token-a', fanB: 'token-b', fanC: 'token-c' },
    names,
    service: {
      async signup() {
        throw new Error('Not used')
      },
      async login() {
        throw new Error('Not used')
      },
      async verifyToken(token: string) {
        return users.get(token) ?? null
      },
    },
  }
}

function createPhase3Harness(options?: {
  onSettled?: (matchId: string) => void
  onBall?: Parameters<typeof createMatchSimulator>[0]['onBall']
}) {
  const auth = createMultiFanAuth()
  const ballStore = createInMemoryBallStore()
  const predictionStore = createInMemoryPredictionStore(auth.names)

  const scorer = createOverScorer({
    ballStore,
    predictionStore,
    matchId: DEMO_MATCH_ID,
    onSettled: options?.onSettled,
    retryDelaysMs: [25, 50],
  })

  const simulator = createMatchSimulator({
    ballStore,
    intervalMs: 2500,
    onBall: options?.onBall,
    onAfterBall(event, cycleBalls) {
      scorer.scheduleSettle(event, cycleBalls)
    },
  })

  const app = createApp({
    authService: auth.service,
    ballStore,
    predictionStore,
    simulator,
  })

  return { auth, ballStore, predictionStore, scorer, simulator, app }
}

async function waitForLeaderboard(
  app: ReturnType<typeof createApp>,
  token?: string,
  expectedMinLength = 1,
) {
  const deadline = Date.now() + 1500
  while (Date.now() < deadline) {
    const req = request(app).get('/api/matches/demo/leaderboard')
    if (token) req.set('Authorization', `Bearer ${token}`)
    const res = await req
    if (res.status === 200 && res.body.leaderboard.length >= expectedMinLength) {
      return res
    }
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('Timed out waiting for async leaderboard settlement')
}

describe('Phase 3 predictions contract, validation, locking, scoring, and restart', () => {
  it('requires Bearer auth and rejects invalid prediction payloads', async () => {
    const { app, auth } = createPhase3Harness()

    const noAuth = await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 2, over: 1, bucket: '0-5' })
    assert.equal(noAuth.status, 401)

    const badBucket = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 1, bucket: '12+' })
    assert.equal(badBucket.status, 400)

    const badOver = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 0, bucket: '0-5' })
    assert.equal(badOver.status, 400)

    const badInnings = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 1, over: 1, bucket: '0-5' })
    assert.equal(badInnings.status, 400)

    const unknownMatch = await request(app)
      .post('/api/matches/nope/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 1, bucket: '0-5' })
    assert.equal(unknownMatch.status, 404)
  })

  it('rejects late (already started), wrong-over, and duplicate predictions', async () => {
    const { app, auth, simulator } = createPhase3Harness()
    await simulator.init()

    // Start Over 1 (ball 0.1). Over 1 is now locked; only Over 2 is open.
    await simulator.step()

    const lateOver1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 1, bucket: '11+' })
    assert.equal(lateOver1.status, 409)

    const skipAheadOver3 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 3, bucket: '6-10' })
    assert.equal(skipAheadOver3.status, 400)

    const validOver2 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 2, bucket: '11+' })
    assert.equal(validOver2.status, 201)
    assert.equal(validOver2.body.prediction.cycle, 1)
    assert.equal(validOver2.body.prediction.over, 2)

    const duplicateOver2 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 2, bucket: '0-5' })
    assert.equal(duplicateOver2.status, 409)
  })

  it('scores using all runs including extras (10 exact, 3 adjacent, 0 far) and updates leaderboard', async () => {
    const { app, auth, simulator } = createPhase3Harness()
    await simulator.init()

    await simulator.step()

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 2, bucket: '11+' })
      .expect(201)

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanB}`)
      .send({ innings: 2, over: 2, bucket: '6-10' })
      .expect(201)

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanC}`)
      .send({ innings: 2, over: 2, bucket: '0-5' })
      .expect(201)

    for (let i = 1; i < 13; i += 1) {
      await simulator.step()
    }

    const lbRes = await waitForLeaderboard(app, auth.tokens.fanA, 3)
    assert.deepEqual(
      lbRes.body.leaderboard.map((e: { name: string; points: number; correct: number }) => ({
        name: e.name,
        points: e.points,
        correct: e.correct,
      })),
      [
        { name: 'Alice Fan', points: 10, correct: 1 },
        { name: 'Bob Fan', points: 3, correct: 0 },
        { name: 'Charlie Fan', points: 0, correct: 0 },
      ],
    )
    assert.equal(lbRes.body.myPredictions[0].actualRuns, 12)
    assert.equal(lbRes.body.myPredictions[0].actualBucket, '11+')
    assert.equal(lbRes.body.myPredictions[0].points, 10)
  })

  it('opens Cycle+1 Over 1 during the final over of a cycle and settles it cleanly after loop', async () => {
    const { app, auth, simulator } = createPhase3Harness()
    await simulator.init()

    for (let i = 0; i < 20; i += 1) {
      await simulator.step()
    }

    const lbDuringLastOver = await request(app).get('/api/matches/demo/leaderboard')
    assert.equal(lbDuringLastOver.status, 200)
    assert.deepEqual(lbDuringLastOver.body.openWindow, {
      cycle: 2,
      innings: 2,
      over: 1,
      wrapsToNextCycle: true,
    })

    const lateOver4 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 4, bucket: '6-10' })
    assert.equal(lateOver4.status, 409)

    const nextCycleOver1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 1, bucket: '11+' })
    assert.equal(nextCycleOver1.status, 201)
    assert.equal(nextCycleOver1.body.prediction.cycle, 2)
    assert.equal(nextCycleOver1.body.prediction.over, 1)

    for (let i = 0; i < DEMO_SCRIPT.length - 20 + 6; i += 1) {
      await simulator.step()
    }

    const lbAfterLoop = await waitForLeaderboard(app, undefined, 1)
    assert.equal(lbAfterLoop.body.leaderboard[0].points, 10)
    assert.equal(lbAfterLoop.body.leaderboard[0].correct, 1)
  })

  it('never double-counts scores across restarts and catches up unsettled completed overs', async () => {
    const auth = createMultiFanAuth()
    const ballStore = createInMemoryBallStore()
    const predictionStore = createInMemoryPredictionStore(auth.names)

    const simBeforeCrash = createMatchSimulator({ ballStore, intervalMs: 2500 })
    await simBeforeCrash.init()

    const app = createApp({
      authService: auth.service,
      ballStore,
      predictionStore,
      simulator: simBeforeCrash,
    })

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 1, bucket: '11+' })
      .expect(201)

    for (let i = 0; i < 6; i += 1) {
      await simBeforeCrash.step()
    }

    const beforeRestartLb = await request(app).get('/api/matches/demo/leaderboard')
    assert.equal(beforeRestartLb.body.leaderboard.length, 0)

    const settledFirst = await settlePendingCompletedOvers(ballStore, predictionStore, DEMO_MATCH_ID)
    const settledSecond = await settlePendingCompletedOvers(ballStore, predictionStore, DEMO_MATCH_ID)
    const settledManual = await predictionStore.settleOver({
      matchId: DEMO_MATCH_ID,
      cycle: 1,
      innings: 2,
      over: 1,
      actualRuns: 13,
      actualBucket: '11+',
      scoreForBucket: (predicted) => scorePrediction(predicted, '11+'),
    })

    assert.equal(settledFirst, 1)
    assert.equal(settledSecond, 0)
    assert.equal(settledManual, 0)

    const afterRestartLb = await request(app).get('/api/matches/demo/leaderboard')
    assert.equal(afterRestartLb.body.leaderboard.length, 1)
    assert.equal(afterRestartLb.body.leaderboard[0].points, 10)
    assert.equal(afterRestartLb.body.leaderboard[0].settledCount, 1)
  })
})

describe('Phase 3 non-blocking scoring, >2500 leaderboard pagination, and over-start lock', () => {
  it('broadcasts the ball immediately without waiting for slow/failing scoring, retries, then emits leaderboard WS event', async () => {
    const auth = createMultiFanAuth()
    const ballStore = createInMemoryBallStore()
    const basePredictionStore = createInMemoryPredictionStore(auth.names)

    let settleCalls = 0
    const flakySlowPredictionStore: PredictionStore = {
      ...basePredictionStore,
      async settleOver(input) {
        settleCalls += 1
        // Slow and failing on first attempt to prove WebSocket ball broadcast is never blocked.
        await new Promise((r) => setTimeout(r, 120))
        if (settleCalls === 1) {
          throw new Error('Temporary scoring DB failure')
        }
        return basePredictionStore.settleOver(input)
      },
    }

    let hub: ReturnType<typeof attachWebSocketServer>
    const scorer = createOverScorer({
      ballStore,
      predictionStore: flakySlowPredictionStore,
      matchId: DEMO_MATCH_ID,
      retryDelaysMs: [30, 60],
      onSettled(matchId) {
        hub.broadcastLeaderboard(matchId)
      },
    })

    const simulator = createMatchSimulator({
      ballStore,
      intervalMs: 2500,
      onBall(event) {
        hub.broadcast(event)
      },
      onAfterBall(event, cycleBalls) {
        scorer.scheduleSettle(event, cycleBalls)
      },
    })

    const app = createApp({
      authService: auth.service,
      ballStore,
      predictionStore: flakySlowPredictionStore,
      simulator,
    })

    const server = http.createServer(app)
    hub = attachWebSocketServer(server, ballStore)

    await new Promise<void>((resolve) => server.listen(0, resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      await simulator.init()
      await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${auth.tokens.fanA}`)
        .send({ innings: 2, over: 1, bucket: '11+' })
        .expect(201)

      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`)
      const messages: Array<{ type: string; seq?: number; matchId?: string }> = []
      await new Promise<void>((resolve) => ws.once('open', resolve))
      ws.on('message', (raw) => {
        messages.push(JSON.parse(String(raw)))
      })

      for (let i = 0; i < 5; i += 1) {
        await simulator.step()
      }

      // Measure ball 6 broadcast latency: must arrive well before the 120ms scoring delay!
      const beforeBall6 = Date.now()
      await simulator.step()

      while (messages.filter((m) => m.type === 'ball').length < 6) {
        await new Promise((r) => setTimeout(r, 5))
      }
      const ball6LatencyMs = Date.now() - beforeBall6
      assert.ok(ball6LatencyMs < 80, `Expected ball broadcast before scoring (<80ms), got ${ball6LatencyMs}ms`)

      // Wait for retry + successful settlement + {"type":"leaderboard"} message (no seq).
      const deadline = Date.now() + 2000
      while (!messages.some((m) => m.type === 'leaderboard') && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15))
      }

      const leaderboardMsg = messages.find((m) => m.type === 'leaderboard')
      assert.ok(leaderboardMsg, 'Expected {"type":"leaderboard"} WebSocket notification after scoring')
      assert.equal('seq' in leaderboardMsg, false)
      assert.ok(settleCalls >= 2, 'Expected scoring retry after initial failure')

      const lbRes = await request(app).get('/api/matches/demo/leaderboard')
      assert.equal(lbRes.body.leaderboard[0].points, 10)
      ws.close()
    } finally {
      scorer.stop()
      await hub.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('paginates leaderboard accurately across >2500 prediction rows with a 1000-row cap', async () => {
    const auth = createMultiFanAuth()
    const seedRows: PredictionRecord[] = []
    const now = new Date().toISOString()

    // 2600 settled predictions: 1300 for Alice (10 pts), 800 for Bob (3 pts), 500 for Charlie (0 pts)
    for (let i = 1; i <= 2600; i += 1) {
      const userId = i <= 1300 ? 'fan-a' : i <= 2100 ? 'fan-b' : 'fan-c'
      const points = userId === 'fan-a' ? 10 : userId === 'fan-b' ? 3 : 0
      seedRows.push({
        id: String(i).padStart(6, '0'),
        matchId: DEMO_MATCH_ID,
        cycle: i,
        innings: 2,
        over: 1,
        userId,
        bucket: '11+',
        points,
        actualRuns: 13,
        actualBucket: '11+',
        settledAt: now,
        createdAt: now,
      })
    }

    const cappedPredictionStore = createInMemoryPredictionStore(auth.names, 1000, seedRows)
    const app = createApp({
      authService: auth.service,
      ballStore: createInMemoryBallStore(),
      predictionStore: cappedPredictionStore,
    })

    const res = await request(app).get('/api/matches/demo/leaderboard')
    assert.equal(res.status, 200)
    assert.deepEqual(
      res.body.leaderboard.map((e: { name: string; points: number; correct: number; settledCount: number }) => ({
        name: e.name,
        points: e.points,
        correct: e.correct,
        settledCount: e.settledCount,
      })),
      [
        { name: 'Alice Fan', points: 13000, correct: 1300, settledCount: 1300 },
        { name: 'Bob Fan', points: 2400, correct: 0, settledCount: 800 },
        { name: 'Charlie Fan', points: 0, correct: 0, settledCount: 500 },
      ],
    )
  })

  it('rejects a prediction sent at the exact moment the over starts (while ball insert is in flight)', async () => {
    const auth = createMultiFanAuth()
    const baseBallStore = createInMemoryBallStore()
    let delayNextInsert = false

    const slowOnOverStartStore: BallStore = {
      ...baseBallStore,
      async insertBall(input) {
        if (delayNextInsert) {
          delayNextInsert = false
          await new Promise((r) => setTimeout(r, 75))
        }
        return baseBallStore.insertBall(input)
      },
    }

    const predictionStore = createInMemoryPredictionStore(auth.names)
    const simulator = createMatchSimulator({ ballStore: slowOnOverStartStore })
    const app = createApp({
      authService: auth.service,
      ballStore: slowOnOverStartStore,
      predictionStore,
      simulator,
    })

    await simulator.init()
    // Bowl Over 1 (6 balls) so Over 2 is next to start.
    for (let i = 0; i < 6; i += 1) {
      await simulator.step()
    }

    // Start ball 1.1 (Over 2 begins!) and pause DB insert for 75ms.
    delayNextInsert = true
    const stepPromise = simulator.step()
    await new Promise((r) => setTimeout(r, 10))

    // Prediction sent while ball 1.1 insert is still in flight must be rejected with 409.
    const racePred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${auth.tokens.fanA}`)
      .send({ innings: 2, over: 2, bucket: '11+' })
    assert.equal(racePred.status, 409)

    await stepPromise
  })
})
