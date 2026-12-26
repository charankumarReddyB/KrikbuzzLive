import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, it } from 'node:test'
import request from 'supertest'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { parseBooleanEnv, parseDemoRetentionCycles } from '../config.js'
import { createMatchAsker } from '../matches/ask.js'
import { buildDeliveryKey, createInMemoryCommentaryStore } from '../matches/commentaryStore.js'
import { createInMemoryPredictionStore } from '../matches/predictionStore.js'
import { pruneDemoHistoryCycles } from '../matches/retention.js'
import { calculateScoreboard } from '../matches/scoreboard.js'
import { DEMO_MATCH_ID, DEMO_SCRIPT } from '../matches/script.js'
import { createMatchSimulator } from '../matches/simulator.js'
import { createInMemoryBallStore } from '../matches/store.js'
import type { AuthService, AuthUser, BallEvent, BallStore, StoredBall } from '../types.js'
import { attachWebSocketServer } from '../ws.js'

function createStubAuth(): { service: AuthService; fanToken: string; adminToken: string } {
  const users = new Map<string, AuthUser>([
    ['fan-token', { id: 'u1', email: 'fan@example.com', name: 'Fan', role: 'fan' }],
    ['admin-token', { id: 'u2', email: 'admin@example.com', name: 'Admin', role: 'admin' }],
  ])

  return {
    fanToken: 'fan-token',
    adminToken: 'admin-token',
    service: {
      async signup() {
        throw new Error('Not used in Phase 2 tests')
      },
      async login() {
        throw new Error('Not used in Phase 2 tests')
      },
      async verifyToken(token: string) {
        return users.get(token) ?? null
      },
    },
  }
}

function connectWsClient(url: string): Promise<{
  ws: WebSocket
  received: BallEvent[]
  waitForCount: (count: number, timeoutMs?: number) => Promise<BallEvent[]>
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const received: BallEvent[] = []
    const waiters: Array<{ count: number; done: (items: BallEvent[]) => void }> = []

    ws.on('message', (raw) => {
      const event = JSON.parse(String(raw)) as BallEvent
      received.push(event)
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (received.length >= waiters[i].count) {
          const [waiter] = waiters.splice(i, 1)
          waiter.done([...received])
        }
      }
    })

    const waitForCount = (count: number, timeoutMs = 2000) => {
      if (received.length >= count) {
        return Promise.resolve([...received])
      }
      return new Promise<BallEvent[]>((res, rej) => {
        const timer = setTimeout(() => {
          rej(new Error(`Timed out waiting for ${count} messages; got ${received.length}`))
        }, timeoutMs)
        waiters.push({
          count,
          done: (items) => {
            clearTimeout(timer)
            res(items)
          },
        })
      })
    }

    ws.once('open', () => resolve({ ws, received, waitForCount }))
    ws.once('error', reject)
  })
}

describe('Phase 2 scoreboard calculation', () => {
  it('computes runs, wickets, legal-ball overs, and run rate accurately across extras', () => {
    const seeded: StoredBall[] = DEMO_SCRIPT.slice(0, 9).map((b, idx) => ({
      ...b,
      matchId: DEMO_MATCH_ID,
      cycle: 1,
      seq: idx + 1,
      createdAt: new Date().toISOString(),
    }))

    // First 9 balls include 1 wide (ball #8, 1.2 Wd) so there are 8 legal balls = 1.2 overs.
    // Runs: 4 + 0 + 1 + 6 + 0 + 2 + 1 + 1(wd) + 4 = 19; wickets: 1; RR = 19 * 6 / 8 = 14.25
    const sb = calculateScoreboard(seeded)
    assert.equal(sb.runs, 19)
    assert.equal(sb.wickets, 1)
    assert.equal(sb.legalBalls, 8)
    assert.equal(sb.overs, '1.2')
    assert.equal(sb.runRate, 14.25)
    assert.deepEqual(sb.extras, { total: 1, wides: 1, noballs: 0, byes: 0, legbyes: 0 })
  })

  it('computes full cycle totals accurately', () => {
    const fullCycle: StoredBall[] = DEMO_SCRIPT.map((b, idx) => ({
      ...b,
      matchId: DEMO_MATCH_ID,
      cycle: 1,
      seq: idx + 1,
      createdAt: new Date().toISOString(),
    }))

    const sb = calculateScoreboard(fullCycle)
    assert.equal(sb.runs, 47)
    assert.equal(sb.wickets, 3)
    assert.equal(sb.legalBalls, 24)
    assert.equal(sb.overs, '4.0')
    assert.equal(sb.runRate, 11.75)
    assert.deepEqual(sb.extras, { total: 2, wides: 1, noballs: 1, byes: 0, legbyes: 0 })
    assert.deepEqual(sb.fallOfWickets, ['11/1', '27/2', '42/3'])
    assert.deepEqual(sb.overTotals, [13, 12, 13, 9])
    assert.equal(sb.statusText, 'India won by 7 wickets')
  })

  it('enforces cricket laws for wides, no-balls (with boundary), byes, leg-byes, wicket types, and bowler vs team runs', () => {
    const now = new Date().toISOString()
    const deliveries: StoredBall[] = [
      // 1. Wide (+1 team run, +1 bowler run, NOT legal, NOT batter ball faced)
      { seq: 1, matchId: 'demo', cycle: 1, innings: 2, overNumber: 0, ballInOver: 1, over: '0.1', ball: 'Wd', runs: 0, extras: 1, extraType: 'wide', isLegal: false, isWicket: false, batter: 'Batter A', nonStriker: 'Batter B', bowler: 'Bowler X', dismissal: null, commentary: 'Wide', createdAt: now },
      // 2. No-ball + 4 runs (+5 team, +4 batter runs, +1 ball faced, +5 bowler, NOT legal)
      { seq: 2, matchId: 'demo', cycle: 1, innings: 2, overNumber: 0, ballInOver: 1, over: '0.1', ball: 'Nb', runs: 4, extras: 1, extraType: 'noball', isLegal: false, isWicket: false, batter: 'Batter A', nonStriker: 'Batter B', bowler: 'Bowler X', dismissal: null, commentary: 'Nb 4', createdAt: now },
      // 3. 2 Byes (+2 team, 0 batter runs, +1 legal ball, +1 ball faced, 0 bowler runs)
      { seq: 3, matchId: 'demo', cycle: 1, innings: 2, overNumber: 0, ballInOver: 1, over: '0.1', ball: 'B', runs: 0, extras: 2, extraType: 'bye', isLegal: true, isWicket: false, batter: 'Batter A', nonStriker: 'Batter B', bowler: 'Bowler X', dismissal: null, commentary: '2 byes', createdAt: now },
      // 4. 1 Leg-bye (+1 team, 0 batter runs, +1 legal ball, +1 ball faced, 0 bowler runs)
      { seq: 4, matchId: 'demo', cycle: 1, innings: 2, overNumber: 0, ballInOver: 2, over: '0.2', ball: 'Lb', runs: 0, extras: 1, extraType: 'legbye', isLegal: true, isWicket: false, batter: 'Batter B', nonStriker: 'Batter A', bowler: 'Bowler X', dismissal: null, commentary: '1 lb', createdAt: now },
      // 5. Run out wicket on legal ball
      { seq: 5, matchId: 'demo', cycle: 1, innings: 2, overNumber: 0, ballInOver: 3, over: '0.3', ball: 'W', runs: 0, extras: 0, extraType: null, isLegal: true, isWicket: true, batter: 'Batter B', nonStriker: 'Batter A', bowler: 'Bowler X', dismissal: 'run out (Fielder Z)', commentary: 'Run out', createdAt: now },
      // 6-8. Dot balls by Bowler Y in over 1 + 1 bye (should STILL count Bowler Y's over as a maiden!)
      ...([1, 2, 3, 4, 5] as const).map((bNum, i) => ({
        seq: 6 + i, matchId: 'demo', cycle: 1, innings: 2, overNumber: 1, ballInOver: bNum, over: `1.${bNum}`, ball: '0', runs: 0, extras: 0, extraType: null, isLegal: true, isWicket: false, batter: 'Batter A', nonStriker: 'Batter C', bowler: 'Bowler Y', dismissal: null, commentary: 'Dot', createdAt: now,
      })),
      { seq: 11, matchId: 'demo', cycle: 1, innings: 2, overNumber: 1, ballInOver: 6, over: '1.6', ball: 'B', runs: 0, extras: 1, extraType: 'bye', isLegal: true, isWicket: false, batter: 'Batter A', nonStriker: 'Batter C', bowler: 'Bowler Y', dismissal: null, commentary: '1 bye', createdAt: now },
    ]

    const sb = calculateScoreboard(deliveries)
    // Team runs: 1(wd) + 5(nb+4) + 2(bye) + 1(lb) + 0 + 1(bye) = 10; 9 legal balls = 1.3 overs
    assert.equal(sb.runs, 10)
    assert.equal(sb.legalBalls, 9)
    assert.equal(sb.overs, '1.3')
    assert.equal(sb.wickets, 1)
    assert.deepEqual(sb.extras, { total: 6, wides: 1, noballs: 1, byes: 3, legbyes: 1 })

    const batterA = sb.batters.find((b) => b.name === 'Batter A')!
    assert.equal(batterA.runs, 4) // Only boundary off noball, not wide/byes
    assert.equal(batterA.balls, 8) // Excludes wide, includes noball, bye, and 6 legals
    assert.equal(batterA.fours, 1)

    const batterB = sb.batters.find((b) => b.name === 'Batter B')!
    assert.equal(batterB.runs, 0)
    assert.equal(batterB.balls, 2)
    assert.equal(batterB.notOut, false)
    assert.equal(batterB.dismissal, 'run out (Fielder Z)')

    const bowlerX = sb.bowlers.find((bw) => bw.name === 'Bowler X')!
    assert.equal(bowlerX.overs, '0.3') // 3 legal balls (bye, lb, wicket), not wide/noball
    assert.equal(bowlerX.runs, 6) // 1(wd) + 5(nb+4), byes & legbyes excluded

    const bowlerY = sb.bowlers.find((bw) => bw.name === 'Bowler Y')!
    assert.equal(bowlerY.overs, '1.0')
    assert.equal(bowlerY.runs, 0)
    assert.equal(bowlerY.maidens, 1) // 1 bye does not break Bowler Y's maiden over
  })
})

describe('Phase 2 simulator persistence, looping, and REST endpoints', () => {
  it('loops forever with strictly increasing seq and resumes after restart', async () => {
    const store = createInMemoryBallStore()
    const sim1 = createMatchSimulator({ ballStore: store, intervalMs: 2500 })
    await sim1.init()

    const emitted: BallEvent[] = []
    for (let i = 0; i < DEMO_SCRIPT.length + 2; i += 1) {
      emitted.push(await sim1.step())
    }

    assert.deepEqual(
      emitted.map((e) => e.seq),
      Array.from({ length: DEMO_SCRIPT.length + 2 }, (_, i) => i + 1),
    )
    assert.equal(emitted[DEMO_SCRIPT.length - 1].cycle, 1)
    assert.equal(emitted[DEMO_SCRIPT.length].cycle, 2)
    assert.equal(emitted[DEMO_SCRIPT.length].scoreboard.runs, 4)
    assert.equal(emitted[DEMO_SCRIPT.length].scoreboard.overs, '0.1')

    // Simulate a server restart with a fresh simulator reading from the same persistent store.
    const sim2 = createMatchSimulator({ ballStore: store, intervalMs: 2500 })
    await sim2.init()
    const afterRestart = await sim2.step()

    assert.equal(afterRestart.seq, DEMO_SCRIPT.length + 3)
    assert.equal(afterRestart.cycle, 2)
    assert.equal(afterRestart.over, '0.3')
  })

  it('serves GET /api/matches, GET /api/matches/:id/balls?since, and admin simulate controls', async () => {
    const store = createInMemoryBallStore()
    const sim = createMatchSimulator({ ballStore: store, intervalMs: 2500 })
    await sim.init()
    await sim.step()
    await sim.step()
    await sim.step()

    const auth = createStubAuth()
    const app = createApp({ authService: auth.service, ballStore: store, simulator: sim })

    const matchesRes = await request(app).get('/api/matches')
    assert.equal(matchesRes.status, 200)
    const demo = matchesRes.body.matches.find((m: { id: string }) => m.id === 'demo')
    assert.ok(demo)
    assert.equal(demo.latestSeq, 3)
    assert.equal(demo.sa, '5/0 (0.3)')
    assert.equal(demo.scoreboard.runs, 5)

    const ballsRes = await request(app).get('/api/matches/demo/balls?since=1')
    assert.equal(ballsRes.status, 200)
    assert.deepEqual(
      ballsRes.body.balls.map((b: BallEvent) => b.seq),
      [2, 3],
    )
    assert.equal(ballsRes.body.balls[0].type, 'ball')

    const badSince = await request(app).get('/api/matches/demo/balls?since=abc')
    assert.equal(badSince.status, 400)

    const missingMatch = await request(app).get('/api/matches/unknown/balls')
    assert.equal(missingMatch.status, 404)

    const fanSim = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${auth.fanToken}`)
      .send({ action: 'stop' })
    assert.equal(fanSim.status, 403)

    const adminStop = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${auth.adminToken}`)
      .send({ action: 'stop' })
    assert.equal(adminStop.status, 200)
    assert.equal(adminStop.body.running, false)
  })
})

describe('Phase 2 WebSocket 50-client fan-out and gap-free reconnect', () => {
  let server: http.Server
  let port: number
  let store: BallStore
  let hub: ReturnType<typeof attachWebSocketServer>
  let sim: ReturnType<typeof createMatchSimulator>

  before(async () => {
    store = createInMemoryBallStore()
    const auth = createStubAuth()
    sim = createMatchSimulator({
      ballStore: store,
      intervalMs: 2500,
      onBall: (event) => hub.broadcast(event),
    })
    const app = createApp({ authService: auth.service, ballStore: store, simulator: sim })
    server = http.createServer(app)
    hub = attachWebSocketServer(server, store)

    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const addr = server.address()
        port = typeof addr === 'object' && addr ? addr.port : 0
        resolve()
      })
    })
    await sim.init()
  })

  after(async () => {
    sim.stop()
    await hub.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('delivers every ball in order within 1 second to 50 concurrent WebSocket clients', async () => {
    const clients = await Promise.all(
      Array.from({ length: 50 }, () => connectWsClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`)),
    )

    try {
      const started = Date.now()
      for (let i = 0; i < 4; i += 1) {
        await sim.step()
      }

      const batches = await Promise.all(clients.map((c) => c.waitForCount(4, 1000)))
      const elapsed = Date.now() - started
      assert.ok(elapsed < 1000, `Expected 50-client fan-out under 1000ms, took ${elapsed}ms`)

      for (const events of batches) {
        assert.deepEqual(
          events.map((e) => e.seq),
          [1, 2, 3, 4],
        )
        assert.ok(events.every((e) => e.type === 'ball'))
      }
    } finally {
      for (const c of clients) {
        c.ws.close()
      }
    }
  })

  it('replays all missed balls in order before live balls on reconnect with zero duplicates', async () => {
    // Emit balls 5, 6, 7 while the client is disconnected (client last saw seq=4).
    await sim.step() // seq 5
    await sim.step() // seq 6
    await sim.step() // seq 7

    const client = await connectWsClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=4`)
    try {
      const missed = await client.waitForCount(3, 1500)
      assert.deepEqual(
        missed.map((e) => e.seq),
        [5, 6, 7],
      )

      // Now emit live ball 8 and verify strict ordering with no gaps or duplicates.
      await sim.step()
      const all = await client.waitForCount(4, 1500)
      assert.deepEqual(
        all.map((e) => e.seq),
        [5, 6, 7, 8],
      )
    } finally {
      client.ws.close()
    }
  })

  it('avoids gaps and duplicates when a live ball arrives mid-reconnect replay', async () => {
    const delayedStore: BallStore = {
      ...store,
      async getBallsSince(matchId, since) {
        await new Promise((r) => setTimeout(r, 50))
        return store.getBallsSince(matchId, since)
      },
    }

    const raceServer = http.createServer()
    const raceHub = attachWebSocketServer(raceServer, delayedStore)
    const raceSim = createMatchSimulator({
      ballStore: store,
      intervalMs: 2500,
      onBall: (event) => raceHub.broadcast(event),
    })
    await raceSim.init()

    await new Promise<void>((resolve) => raceServer.listen(0, resolve))
    const addr = raceServer.address()
    const racePort = typeof addr === 'object' && addr ? addr.port : 0

    try {
      // Client reconnects from since=6 (missed 7, 8) while ball 9 is broadcast mid-query.
      const connectPromise = connectWsClient(`ws://127.0.0.1:${racePort}/ws?matchId=demo&since=6`)
      await new Promise((r) => setTimeout(r, 15))
      await raceSim.step() // seq 9 emitted while getBallsSince is paused

      const client = await connectPromise
      const events = await client.waitForCount(3, 1500)
      assert.deepEqual(
        events.map((e) => e.seq),
        [7, 8, 9],
      )
      client.ws.close()
    } finally {
      await raceHub.close()
      await new Promise<void>((resolve) => raceServer.close(() => resolve()))
    }
  })
})

describe('Phase 2 pagination (>2500 balls), SIMULATOR_ENABLED, and DB failure safety', () => {
  it('paginates balls?since, WebSocket replay, and current-cycle scoreboard across >2500 balls with 1000-row page cap', async () => {
    // 100 full cycles (2600 balls) + 3 balls into cycle 101 = 2603 balls total.
    const totalBalls = DEMO_SCRIPT.length * 100 + 3
    const seed: StoredBall[] = []
    for (let i = 0; i < totalBalls; i += 1) {
      const cycle = Math.floor(i / DEMO_SCRIPT.length) + 1
      const template = DEMO_SCRIPT[i % DEMO_SCRIPT.length]
      seed.push({
        ...template,
        matchId: DEMO_MATCH_ID,
        cycle,
        seq: i + 1,
        createdAt: new Date(1700000000000 + i * 1000).toISOString(),
      })
    }

    const cappedStore = createInMemoryBallStore(seed, 1000)
    const auth = createStubAuth()
    const app = createApp({ authService: auth.service, ballStore: cappedStore })
    const server = http.createServer(app)
    const hub = attachWebSocketServer(server, cappedStore)

    await new Promise<void>((resolve) => server.listen(0, resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      // Scoreboard must read ONLY cycle 101 (3 balls -> 5/0 in 0.3 overs), not older cycles.
      const matchesRes = await request(app).get('/api/matches')
      assert.equal(matchesRes.status, 200)
      const demo = matchesRes.body.matches.find((m: { id: string }) => m.id === 'demo')
      assert.equal(demo.currentCycle, 101)
      assert.equal(demo.latestSeq, 2603)
      assert.equal(demo.sa, '5/0 (0.3)')

      // REST balls?since=50 must paginate through 1000-row pages and return all 2553 balls (51..2603).
      const ballsRes = await request(app).get('/api/matches/demo/balls?since=50')
      assert.equal(ballsRes.status, 200)
      const restSeqs = ballsRes.body.balls.map((b: BallEvent) => b.seq)
      assert.equal(restSeqs.length, 2553)
      assert.equal(restSeqs[0], 51)
      assert.equal(restSeqs[restSeqs.length - 1], 2603)
      for (let i = 1; i < restSeqs.length; i += 1) {
        assert.equal(restSeqs[i], restSeqs[i - 1] + 1)
      }

      // WebSocket replay from since=50 must also return all 2553 balls in exact order.
      const client = await connectWsClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=50`)
      try {
        const wsEvents = await client.waitForCount(2553, 5000)
        assert.equal(wsEvents.length, 2553)
        assert.equal(wsEvents[0].seq, 51)
        assert.equal(wsEvents[wsEvents.length - 1].seq, 2603)
        for (let i = 1; i < wsEvents.length; i += 1) {
          assert.equal(wsEvents[i].seq, wsEvents[i - 1].seq + 1)
        }
      } finally {
        client.ws.close()
      }
    } finally {
      await hub.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('parses SIMULATOR_ENABLED and returns 409 on simulate when disabled', async () => {
    assert.equal(parseBooleanEnv('SIMULATOR_ENABLED', true, {}), true)
    assert.equal(parseBooleanEnv('SIMULATOR_ENABLED', true, { SIMULATOR_ENABLED: 'false' }), false)
    assert.equal(parseBooleanEnv('SIMULATOR_ENABLED', true, { SIMULATOR_ENABLED: '0' }), false)
    assert.equal(parseBooleanEnv('SIMULATOR_ENABLED', false, { SIMULATOR_ENABLED: 'true' }), true)
    assert.throws(() => parseBooleanEnv('SIMULATOR_ENABLED', true, { SIMULATOR_ENABLED: 'maybe' }))

    const auth = createStubAuth()
    const app = createApp({
      authService: auth.service,
      ballStore: createInMemoryBallStore(),
      simulatorEnabled: false,
    })
    const res = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${auth.adminToken}`)
      .send({ action: 'start' })
    assert.equal(res.status, 409)
  })

  it('does not crash or broadcast an unsaved ball when insertBall fails', async () => {
    const baseStore = createInMemoryBallStore()
    let insertAttempts = 0
    const flakyStore: BallStore = {
      ...baseStore,
      async insertBall(input) {
        insertAttempts += 1
        if (insertAttempts === 2) {
          throw new Error('Simulated DB insert failure')
        }
        return baseStore.insertBall(input)
      },
    }

    const broadcastEvents: BallEvent[] = []
    const sim = createMatchSimulator({
      ballStore: flakyStore,
      intervalMs: 25,
      onBall: (event) => broadcastEvents.push(event),
    })

    await sim.init()
    sim.start()

    // Wait until at least 3 ticks have elapsed (1st succeeds, 2nd fails, 3rd retries ball #2).
    const deadline = Date.now() + 2000
    while (broadcastEvents.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20))
    }
    sim.stop()

    assert.ok(insertAttempts >= 3)
    assert.equal(broadcastEvents.length >= 2, true)
    // Only saved balls were broadcast, and ball #2 (over 0.2) was retried rather than skipped.
    assert.equal(broadcastEvents[0].seq, 1)
    assert.equal(broadcastEvents[0].over, '0.1')
    assert.equal(broadcastEvents[1].seq, 2)
    assert.equal(broadcastEvents[1].over, '0.2')
    const persisted = await baseStore.getBallsSince(DEMO_MATCH_ID, 0)
    assert.deepEqual(
      persisted.map((b) => b.seq),
      broadcastEvents.slice(0, persisted.length).map((b) => b.seq),
    )
  })

  it('starts from only the latest ball when since is omitted and coalesces 50 simultaneous connections', async () => {
    const seed: StoredBall[] = DEMO_SCRIPT.slice(0, 10).map((template, i) => ({
      ...template,
      matchId: DEMO_MATCH_ID,
      cycle: 1,
      seq: i + 1,
      createdAt: new Date(1700000000000 + i * 1000).toISOString(),
    }))

    const baseStore = createInMemoryBallStore(seed)
    let currentCycleCalls = 0
    let fullSinceCalls = 0
    const spyStore: BallStore = {
      ...baseStore,
      async getBallsSince(matchId, since) {
        fullSinceCalls += 1
        return baseStore.getBallsSince(matchId, since)
      },
      async getCurrentCycleBalls(matchId) {
        currentCycleCalls += 1
        await new Promise((r) => setTimeout(r, 25))
        return baseStore.getCurrentCycleBalls(matchId)
      },
    }

    const server = http.createServer()
    const hub = attachWebSocketServer(server, spyStore)
    const sim = createMatchSimulator({
      ballStore: spyStore,
      intervalMs: 2500,
      onBall: (event) => hub.broadcast(event),
    })
    await sim.init()
    currentCycleCalls = 0
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      const clients = await Promise.all(
        Array.from({ length: 50 }, () => connectWsClient(`ws://127.0.0.1:${port}/ws?matchId=demo`)),
      )
      try {
        // Each client must receive ONLY latest seq=10 initially (not 1..9), and coalesced DB call count = 1.
        const initialBatches = await Promise.all(clients.map((c) => c.waitForCount(1, 2000)))
        for (const batch of initialBatches) {
          assert.equal(batch[0].seq, 10)
        }
        assert.equal(currentCycleCalls, 1)
        assert.equal(fullSinceCalls, 0)

        // Ensure no extra historical balls arrive and live ball 11 follows cleanly.
        await sim.step()
        const withLive = await Promise.all(clients.map((c) => c.waitForCount(2, 1500)))
        for (const events of withLive) {
          assert.deepEqual(
            events.map((e) => e.seq),
            [10, 11],
          )
        }
      } finally {
        for (const c of clients) c.ws.close()
      }
    } finally {
      await hub.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('coalesces 50 simultaneous since=0 clients over >2500 balls into one scan without starving live balls', async () => {
    const totalBalls = DEMO_SCRIPT.length * 100 + 3 // 2603 balls
    const seed: StoredBall[] = []
    for (let i = 0; i < totalBalls; i += 1) {
      const cycle = Math.floor(i / DEMO_SCRIPT.length) + 1
      const template = DEMO_SCRIPT[i % DEMO_SCRIPT.length]
      seed.push({
        ...template,
        matchId: DEMO_MATCH_ID,
        cycle,
        seq: i + 1,
        createdAt: new Date(1700000000000 + i * 1000).toISOString(),
      })
    }

    const baseStore = createInMemoryBallStore(seed, 1000)
    let sinceZeroPageCalls = 0
    const spyStore: BallStore = {
      ...baseStore,
      async getBallsSince(matchId, since) {
        if (since === 0) sinceZeroPageCalls += 1
        await new Promise((r) => setTimeout(r, 20))
        return baseStore.getBallsSince(matchId, since)
      },
    }

    const server = http.createServer()
    const hub = attachWebSocketServer(server, spyStore)
    const sim = createMatchSimulator({
      ballStore: spyStore,
      intervalMs: 2500,
      onBall: (event) => hub.broadcast(event),
    })
    await sim.init()
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      const clients = await Promise.all(
        Array.from({ length: 50 }, () => connectWsClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`)),
      )
      try {
        const replayed = await Promise.all(clients.map((c) => c.waitForCount(totalBalls, 10_000)))
        assert.equal(sinceZeroPageCalls, 1)

        const liveStart = Date.now()
        await sim.step() // seq 2604
        const afterLive = await Promise.all(clients.map((c) => c.waitForCount(totalBalls + 1, 2000)))
        const liveElapsed = Date.now() - liveStart
        assert.ok(liveElapsed < 1000, `Live ball after replay took ${liveElapsed}ms`)

        for (const events of afterLive) {
          assert.equal(events.length, totalBalls + 1)
          assert.equal(events[0].seq, 1)
          assert.equal(events[events.length - 1].seq, totalBalls + 1)
        }
        assert.equal(replayed.length, 50)
      } finally {
        for (const c of clients) c.ws.close()
      }
    } finally {
      await hub.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('pruning old demo cycles keeps WebSocket replay, predictions, and leaderboard intact', async () => {
    // Seed 25 full cycles (650 balls) and settle a prediction in an old cycle (cycle 2) before pruning.
    const totalCycles = 25
    const seed: StoredBall[] = []
    for (let c = 1; c <= totalCycles; c += 1) {
      for (let i = 0; i < DEMO_SCRIPT.length; i += 1) {
        seed.push({
          ...DEMO_SCRIPT[i],
          matchId: DEMO_MATCH_ID,
          cycle: c,
          seq: seed.length + 1,
          createdAt: new Date(1700000000000 + seed.length * 1000).toISOString(),
        })
      }
    }

    const store = createInMemoryBallStore(seed)
    const predStore = createInMemoryPredictionStore()
    await predStore.createPrediction({
      matchId: DEMO_MATCH_ID,
      cycle: 2,
      innings: 2,
      over: 1,
      userId: 'u1',
      bucket: '6-10',
    })
    await predStore.settleOver({
      matchId: DEMO_MATCH_ID,
      cycle: 2,
      innings: 2,
      over: 1,
      actualRuns: 8,
      actualBucket: '6-10',
      scoreForBucket: () => 10,
    })

    const server = http.createServer()
    const hub = attachWebSocketServer(server, store)
    const sim = createMatchSimulator({
      ballStore: store,
      intervalMs: 2500,
      onBall: (event) => hub.broadcast(event),
    })
    await sim.init()
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      // Warm cache before pruning, then prune cycles < 6 (retaining cycles 6..25 = 520 balls).
      const beforeClient = await connectWsClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`)
      await beforeClient.waitForCount(totalCycles * DEMO_SCRIPT.length, 4000)
      beforeClient.ws.close()

      const removed = await store.pruneOldCycles!(DEMO_MATCH_ID, 6)
      assert.equal(removed, 5 * DEMO_SCRIPT.length)
      hub.pruneReplayCacheBeforeCycle(DEMO_MATCH_ID, 6)

      // Retained balls replay strictly in order from cycle 6 + accept new cycle 26 live delivery.
      const expectedRetained = 20 * DEMO_SCRIPT.length
      const afterClient = await connectWsClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`)
      try {
        const replayed = await afterClient.waitForCount(expectedRetained, 4000)
        assert.equal(replayed[0].cycle, 6)
        assert.equal(replayed[replayed.length - 1].cycle, 25)

        await sim.step() // cycle 26 ball 1
        const withLive = await afterClient.waitForCount(expectedRetained + 1, 2000)
        assert.equal(withLive[withLive.length - 1].cycle, 26)
        assert.equal(withLive[withLive.length - 1].seq, totalCycles * DEMO_SCRIPT.length + 1)
      } finally {
        afterClient.ws.close()
      }

      // Leaderboard from settled cycle 2 predictions remains 100% preserved after cycle 2 balls were pruned.
      const lb = await predStore.getLeaderboard(DEMO_MATCH_ID)
      assert.equal(lb.length, 1)
      assert.equal(lb[0].points, 10)
    } finally {
      await hub.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('DEMO_RETENTION_CYCLES defaults to 4, preserves unsettled prediction cycles, and leaves leaderboard, commentary, and Ask intact', async () => {
    assert.equal(parseDemoRetentionCycles(undefined), 4)
    assert.equal(parseDemoRetentionCycles(''), 4)
    assert.equal(parseDemoRetentionCycles('4'), 4)
    assert.equal(parseDemoRetentionCycles('7'), 7)
    assert.throws(() => parseDemoRetentionCycles('0'), /DEMO_RETENTION_CYCLES/)
    assert.throws(() => parseDemoRetentionCycles('-1'), /DEMO_RETENTION_CYCLES/)
    assert.throws(() => parseDemoRetentionCycles('abc'), /DEMO_RETENTION_CYCLES/)

    // Seed 8 full cycles (208 balls)
    const totalCycles = 8
    const seed: StoredBall[] = []
    for (let c = 1; c <= totalCycles; c += 1) {
      for (let i = 0; i < DEMO_SCRIPT.length; i += 1) {
        seed.push({
          ...DEMO_SCRIPT[i],
          matchId: DEMO_MATCH_ID,
          cycle: c,
          seq: seed.length + 1,
          createdAt: new Date(1700000000000 + seed.length * 1000).toISOString(),
        })
      }
    }

    const store = createInMemoryBallStore(seed)
    const predStore = createInMemoryPredictionStore()
    // Settled prediction in cycle 2 (should survive ball pruning) + unsettled prediction in cycle 4 (must block pruning cycle 4!)
    await predStore.createPrediction({
      matchId: DEMO_MATCH_ID,
      cycle: 2,
      innings: 2,
      over: 1,
      userId: 'u1',
      bucket: '6-10',
    })
    await predStore.settleOver({
      matchId: DEMO_MATCH_ID,
      cycle: 2,
      innings: 2,
      over: 1,
      actualRuns: 8,
      actualBucket: '6-10',
      scoreForBucket: () => 10,
    })
    await predStore.createPrediction({
      matchId: DEMO_MATCH_ID,
      cycle: 4,
      innings: 2,
      over: 2,
      userId: 'u2',
      bucket: '0-5',
    })

    // Cache commentary for cycle 1 / delivery key to prove it is independent of ball pruning
    const commentaryStore = createInMemoryCommentaryStore()
    const deliveryKey = buildDeliveryKey(seed[0])
    await commentaryStore.save({
      deliveryKey,
      matchId: DEMO_MATCH_ID,
      commentary: 'Crisp drive cleanly timed!',
      source: 'ai',
    })

    // Fail-safe check: transient error fetching unsettled overs must skip pruning rather than risking cycle 4
    await assert.rejects(
      () =>
        pruneDemoHistoryCycles({
          ballStore: store,
          predictionStore: {
            async getUnsettledOvers() {
              throw new Error('temporary db glitch')
            },
          },
          matchId: DEMO_MATCH_ID,
          currentCycle: 8,
          retainedCycles: 4,
        }),
      /temporary db glitch/,
    )
    assert.equal((await store.getBallsSince(DEMO_MATCH_ID, 0)).length, totalCycles * DEMO_SCRIPT.length)

    // With unsettled cycle 4, targetKeepCycle is 5 (8 - 4 + 1) so safeKeepCycle stops at 4 (keeps 4..8 = 5 cycles)
    const firstPrune = await pruneDemoHistoryCycles({
      ballStore: store,
      predictionStore: predStore,
      matchId: DEMO_MATCH_ID,
      currentCycle: 8,
      retainedCycles: 4,
    })
    assert.equal(firstPrune.keptFromCycle, 4)
    assert.equal(firstPrune.removed, 3 * DEMO_SCRIPT.length)
    const afterFirst = await store.getBallsSince(DEMO_MATCH_ID, 0)
    assert.equal(afterFirst.length, 5 * DEMO_SCRIPT.length)
    assert.equal(afterFirst[0].cycle, 4)

    // Settle cycle 4, then prune at cycle 8 with retainedCycles = 4: keeps exactly cycles 5, 6, 7, 8 (4 cycles = 104 balls)
    await predStore.settleOver({
      matchId: DEMO_MATCH_ID,
      cycle: 4,
      innings: 2,
      over: 2,
      actualRuns: 4,
      actualBucket: '0-5',
      scoreForBucket: () => 10,
    })
    const secondPrune = await pruneDemoHistoryCycles({
      ballStore: store,
      predictionStore: predStore,
      matchId: DEMO_MATCH_ID,
      currentCycle: 8,
      retainedCycles: 4,
      lastPrunedMinCycle: firstPrune.keptFromCycle,
    })
    assert.equal(secondPrune.keptFromCycle, 5)
    assert.equal(secondPrune.removed, 1 * DEMO_SCRIPT.length)

    const retainedBalls = await store.getBallsSince(DEMO_MATCH_ID, 0)
    assert.equal(retainedBalls.length, 4 * DEMO_SCRIPT.length)
    assert.equal(retainedBalls[0].cycle, 5)
    assert.equal(retainedBalls[retainedBalls.length - 1].cycle, 8)

    // Leaderboard keeps settled points from both pruned cycles (cycle 2 and cycle 4)
    const lb = await predStore.getLeaderboard(DEMO_MATCH_ID)
    assert.equal(lb.length, 2)
    assert.equal(lb.reduce((sum, row) => sum + row.points, 0), 20)

    // Commentary cache stays intact and reusable for matching deliveries in retained cycles
    const cachedLine = await commentaryStore.getByKey(deliveryKey)
    assert.equal(cachedLine?.commentary, 'Crisp drive cleanly timed!')

    // Ask the Match still computes exact Cycle 8 ground truth
    const asker = createMatchAsker({ ballStore: store })
    const askResult = await asker.ask(DEMO_MATCH_ID, 'What is the current score?')
    assert.equal(askResult.cycle, 8)
    assert.match(askResult.answer, /Cycle 8/)
  })
})
