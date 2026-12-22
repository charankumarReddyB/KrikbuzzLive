import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import request from 'supertest'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { createMatchAsker } from '../matches/ask.js'
import {
  buildGroundedHighlights,
  createInMemorySummaryStore,
  createInningsSummaryWorker,
  verifyHighlightsNumbers,
} from '../matches/inningsSummary.js'
import { createInMemoryLockState, createInMemoryProducerLock } from '../matches/producerLock.js'
import { createInMemoryPubSub } from '../matches/pubsub.js'
import { calculateScoreboard, toBallEvent } from '../matches/scoreboard.js'
import { DEMO_MATCH_ID, DEMO_SCRIPT } from '../matches/script.js'
import { createMatchSimulator } from '../matches/simulator.js'
import { createInMemoryBallStore } from '../matches/store.js'
import type { AuthService, StoredBall } from '../types.js'
import { attachWebSocketServer } from '../ws.js'

const stubAuth: AuthService = {
  async signup() {
    throw new Error('Not used')
  },
  async login() {
    throw new Error('Not used')
  },
  async verifyToken() {
    return null
  },
}

describe('Competition Compliance: M6 previous over, G1 multi-instance Pub/Sub, G2 AI Innings Summary, M7 frontend', () => {
  it('answers "What happened in the previous over?" accurately and refuses before any over completes', async () => {
    const ballStore = createInMemoryBallStore()
    const asker = createMatchAsker({ ballStore })

    // Only 2 balls bowled -> no completed previous over yet -> clean refusal.
    for (let i = 0; i < 2; i += 1) {
      await ballStore.insertBall({ ...DEMO_SCRIPT[i], matchId: DEMO_MATCH_ID, cycle: 1 })
    }
    const early = await asker.ask(DEMO_MATCH_ID, 'What happened in the previous over?')
    assert.equal(early.source, 'refusal')
    assert.match(early.answer, /no completed previous over/i)

    // Complete Over 1 (first 6 balls: 4, 0, 1, 6, W, 2 -> 13 runs, 1 wicket, Mitchell Starc) and start Over 2.
    for (let i = 2; i < 7; i += 1) {
      await ballStore.insertBall({ ...DEMO_SCRIPT[i], matchId: DEMO_MATCH_ID, cycle: 1 })
    }
    const afterOver1 = await asker.ask(DEMO_MATCH_ID, 'What happened in the previous over?')
    assert.match(afterOver1.answer, /Over 1/)
    assert.match(afterOver1.answer, /Mitchell Starc/)
    assert.match(afterOver1.answer, /13 runs/)
    assert.match(afterOver1.answer, /1 wicket/)
  })

  it('G1: fans on two separate backend instances receive ordered deliveries and summaries without duplicates via Pub/Sub', async () => {
    const bus = createInMemoryPubSub()
    const store1 = createInMemoryBallStore()
    const store2 = createInMemoryBallStore()

    const app1 = createApp({ authService: stubAuth, ballStore: store1 })
    const app2 = createApp({ authService: stubAuth, ballStore: store2 })

    const server1 = http.createServer(app1)
    const server2 = http.createServer(app2)

    const hub1 = attachWebSocketServer(server1, store1, { pubsub: bus, channelPrefix: 'test-g1' })
    const hub2 = attachWebSocketServer(server2, store2, { pubsub: bus, channelPrefix: 'test-g1' })

    await Promise.all([
      new Promise<void>((r) => server1.listen(0, '127.0.0.1', r)),
      new Promise<void>((r) => server2.listen(0, '127.0.0.1', r)),
    ])

    const addr1 = server1.address()
    const addr2 = server2.address()
    assert.ok(addr1 && typeof addr1 !== 'string' && addr2 && typeof addr2 !== 'string')

    try {
      const wsFanA = new WebSocket(`ws://127.0.0.1:${addr1.port}/ws?matchId=demo&since=0`)
      const wsFanB = new WebSocket(`ws://127.0.0.1:${addr2.port}/ws?matchId=demo&since=0`)

      await Promise.all([
        new Promise<void>((r) => wsFanA.once('open', () => r())),
        new Promise<void>((r) => wsFanB.once('open', () => r())),
      ])
      await new Promise((r) => setTimeout(r, 40))

      const fanASeqs: number[] = []
      const fanBSeqs: number[] = []
      let fanBChat = ''
      let fanBSummaryHighlights = 0

      wsFanA.on('message', (raw) => {
        const msg = JSON.parse(String(raw))
        if (msg.type === 'ball') fanASeqs.push(msg.seq)
      })
      wsFanB.on('message', (raw) => {
        const msg = JSON.parse(String(raw))
        if (msg.type === 'ball') fanBSeqs.push(msg.seq)
        if (msg.type === 'chat') fanBChat = msg.message.text
        if (msg.type === 'summary') fanBSummaryHighlights = msg.summary.highlights.length
      })

      // Broadcast balls 1 and 2 from Instance 1 only -> Fan B on Instance 2 must receive both in order, no duplicates.
      const b1 = await store1.insertBall({ ...DEMO_SCRIPT[0], matchId: DEMO_MATCH_ID, cycle: 1 })
      const b2 = await store1.insertBall({ ...DEMO_SCRIPT[1], matchId: DEMO_MATCH_ID, cycle: 1 })
      const sb1 = calculateScoreboard([b1])
      const sb2 = calculateScoreboard([b1, b2])

      hub1.broadcast(toBallEvent(b1, sb1))
      // Duplicate broadcast of seq 1 must be ignored on both instances.
      hub1.broadcast(toBallEvent(b1, sb1))
      hub1.broadcast(toBallEvent(b2, sb2))

      hub1.broadcastChat(DEMO_MATCH_ID, {
        id: 'c1',
        matchId: DEMO_MATCH_ID,
        userId: 'u1',
        authorName: 'Fan A',
        text: 'What a drive!',
        createdAt: new Date().toISOString(),
      })

      hub1.broadcastSummary(DEMO_MATCH_ID, {
        matchId: DEMO_MATCH_ID,
        cycle: 1,
        innings: 2,
        highlights: ['Highlight 1', 'Highlight 2', 'Highlight 3'],
        source: 'template',
        createdAt: new Date().toISOString(),
      })

      await new Promise((r) => setTimeout(r, 80))

      assert.deepEqual(fanASeqs, [1, 2])
      assert.deepEqual(fanBSeqs, [1, 2])
      assert.equal(fanBChat, 'What a drive!')
      assert.equal(fanBSummaryHighlights, 3)

      wsFanA.close()
      wsFanB.close()
    } finally {
      await hub1.close()
      await hub2.close()
      await bus.close()
      await Promise.all([
        new Promise<void>((r) => server1.close(() => r())),
        new Promise<void>((r) => server2.close(() => r())),
      ])
    }
  })

  it('G2: generates, verifies numbers, persists, and serves 3 grounded innings summary highlights on completion', async () => {
    const ballStore = createInMemoryBallStore()
    const summaryStore = createInMemorySummaryStore()

    // Full 26-ball chase -> completes Cycle 1 (47/3 in 4.0 overs).
    const fullCycle: StoredBall[] = []
    for (const template of DEMO_SCRIPT) {
      fullCycle.push(await ballStore.insertBall({ ...template, matchId: DEMO_MATCH_ID, cycle: 1 }))
    }
    const sb = calculateScoreboard(fullCycle)
    const grounded = buildGroundedHighlights(sb)
    assert.equal(grounded.length, 3)
    assert.equal(verifyHighlightsNumbers(grounded, sb), true)

    // AI returning an invented stat (999) must be rejected and fall back to verified grounded highlights.
    let aiCalls = 0
    const worker = createInningsSummaryWorker({
      ballStore,
      summaryStore,
      groqApiKey: 'test-key',
      fetchFn: async () => {
        aiCalls += 1
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    highlights: ['India scored 999 runs!', 'Great win!', 'Top bowling!'],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        )
      },
    })

    const generated = await worker.generateNow(DEMO_MATCH_ID, 1, 2, fullCycle)
    assert.ok(generated)
    assert.equal(aiCalls, 1)
    assert.equal(generated.source, 'template')
    assert.equal(generated.highlights.length, 3)
    assert.equal(verifyHighlightsNumbers(generated.highlights, sb), true)

    // Persisted summary is served from GET /api/matches/:id/summary without regenerating.
    const app = createApp({ authService: stubAuth, ballStore, summaryWorker: worker })
    const res = await request(app).get('/api/matches/demo/summary').expect(200)
    assert.equal(aiCalls, 1)
    assert.equal(res.body.summary.highlights.length, 3)
    assert.match(res.body.summary.highlights[0], /47\/3/)

    // Valid grounded AI highlights are accepted once, deduplicated under concurrency, cached, and never block the ball event.
    let validAiCalls = 0
    const aiStore = createInMemorySummaryStore()
    let callbackCount = 0
    const validWorker = createInningsSummaryWorker({
      ballStore,
      summaryStore: aiStore,
      geminiApiKey: 'test-gemini-key',
      timeoutMs: 250,
      onSummary: () => {
        callbackCount += 1
      },
      fetchFn: async () => {
        validAiCalls += 1
        await new Promise((r) => setTimeout(r, 20))
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        highlights: [
                          `India won by 7 wickets finishing ${sb.runs}/${sb.wickets} in ${sb.overs} overs.`,
                          `Target ${sb.target} chased cleanly at run rate ${sb.runRate.toFixed(2)}.`,
                          `India scored ${sb.runs} with ${sb.wickets} wickets down.`,
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        )
      },
    })

    const [p1, p2] = await Promise.all([
      validWorker.generateNow(DEMO_MATCH_ID, 2, 2, fullCycle),
      validWorker.generateNow(DEMO_MATCH_ID, 2, 2, fullCycle),
    ])
    assert.ok(p1 && p2)
    assert.equal(validAiCalls, 1)
    assert.equal(callbackCount, 1)
    assert.equal(p1.source, 'ai')
    assert.equal(p1.highlights.length, 3)
    assert.deepEqual(p1.highlights, p2.highlights)

    // Subsequent cache read hits zero AI calls
    const p3 = await validWorker.generateNow(DEMO_MATCH_ID, 2, 2, fullCycle)
    assert.equal(validAiCalls, 1)
    assert.equal(p3?.source, 'ai')

    // Loop to Cycle 3 with identical demo script AND simulate server restart (brand-new worker instance):
    // must reuse the Supabase/persisted script-hash summary with ZERO repeat AI calls!
    const cycle3SameScript = await validWorker.generateNow(DEMO_MATCH_ID, 3, 2, fullCycle)
    assert.equal(validAiCalls, 1)
    assert.equal(cycle3SameScript?.cycle, 3)
    assert.equal(cycle3SameScript?.source, 'ai')
    assert.deepEqual(cycle3SameScript?.highlights, p1.highlights)

    const restartedWorker = createInningsSummaryWorker({
      ballStore,
      summaryStore: aiStore,
      geminiApiKey: 'test-gemini-key',
      fetchFn: async () => {
        validAiCalls += 1
        throw new Error('Should not call AI after restart when script hash is cached')
      },
    })
    const afterRestart = await restartedWorker.generateNow(DEMO_MATCH_ID, 4, 2, fullCycle)
    assert.equal(validAiCalls, 1)
    assert.equal(afterRestart?.source, 'ai')
    assert.deepEqual(afterRestart?.highlights, p1.highlights)

    // Daily AI cap limits total summary AI calls for novel scripts, falling back to template safely
    let cappedCalls = 0
    const capStore = createInMemorySummaryStore()
    const cappedWorker = createInningsSummaryWorker({
      ballStore,
      summaryStore: capStore,
      geminiApiKey: 'cap-key',
      dailyCap: 1,
      fetchFn: async () => {
        cappedCalls += 1
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        highlights: [
                          `India won by 7 wickets finishing ${sb.runs}/${sb.wickets} in ${sb.overs} overs.`,
                          `Target ${sb.target} chased cleanly at run rate ${sb.runRate.toFixed(2)}.`,
                          `India scored ${sb.runs} with ${sb.wickets} wickets down.`,
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        )
      },
    })
    const firstUnique = await cappedWorker.generateNow(DEMO_MATCH_ID, 1, 2, fullCycle)
    assert.equal(firstUnique?.source, 'ai')
    assert.equal(cappedCalls, 1)

    // Distinct script (last ball changed to 6) -> dailyCap=1 blocks 2nd AI call and falls back to template
    const modifiedCycle = fullCycle.map((b, i) =>
      i === fullCycle.length - 1 ? { ...b, runs: 6, ball: '6' } : b,
    )
    const secondUnique = await cappedWorker.generateNow(DEMO_MATCH_ID, 2, 2, modifiedCycle)
    assert.equal(secondUnique?.source, 'template')
    assert.equal(cappedCalls, 1)
  })

  it('M7: built frontend bundle includes responsive viewport, mobile nav, accessibility attributes, and quota/summary UI', () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url))
    const distDir = path.resolve(__dirname, '../../../frontend/dist')
    assert.ok(fs.existsSync(path.join(distDir, 'index.html')))

    const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8')
    assert.match(html, /width=device-width/)

    const assets = fs.readdirSync(path.join(distDir, 'assets'))
    const jsFile = assets.find((f) => f.endsWith('.js'))
    const cssFile = assets.find((f) => f.endsWith('.css'))
    assert.ok(jsFile && cssFile)

    const js = fs.readFileSync(path.join(distDir, 'assets', jsFile), 'utf8')
    const css = fs.readFileSync(path.join(distDir, 'assets', cssFile), 'utf8')

    // Mobile nav + desktop/tablet responsive breakpoints + accessible status/alerts + G2 summary UI
    assert.match(js, /Mobile navigation/)
    assert.match(js, /Skip to content/)
    assert.match(js, /aria-live/)
    assert.match(js, /QUOTA EXHAUSTED/)
    assert.match(js, /Innings summary highlights/)
    assert.match(css, /40rem|48rem|64rem/)
  })

  it('Simulator Safety: distributed producer lock prevents duplicate generation across two instances and preserves sequence continuity on handoff', async () => {
    const sharedStore = createInMemoryBallStore()
    const lockState = createInMemoryLockState()
    let fakeNow = 1_000_000

    const simA = createMatchSimulator({
      ballStore: sharedStore,
      producerLock: createInMemoryProducerLock(lockState, DEMO_MATCH_ID, 'instance-a', 8000, () => fakeNow),
    })
    const simB = createMatchSimulator({
      ballStore: sharedStore,
      producerLock: createInMemoryProducerLock(lockState, DEMO_MATCH_ID, 'instance-b', 8000, () => fakeNow),
    })

    // Instance A wins lock and steps 3 balls (seq 1, 2, 3).
    const e1 = await simA.tryStep()
    const e2 = await simA.tryStep()
    const e3 = await simA.tryStep()
    assert.ok(e1 && e2 && e3)
    assert.deepEqual([e1.seq, e2.seq, e3.seq], [1, 2, 3])
    assert.equal(simA.isLeader(), true)

    // Instance B attempts to step while Instance A holds lock -> rejected cleanly (0 extra balls written).
    const blocked = await simB.tryStep()
    assert.equal(blocked, null)
    assert.equal(simB.isLeader(), false)
    assert.equal((await sharedStore.getBallsSince(DEMO_MATCH_ID, 0)).length, 3)

    // Instance A stops (releases lock) -> Instance B takes leadership and continues cleanly at seq 4 (ball #4 in script).
    simA.stop()
    const e4 = await simB.tryStep()
    assert.ok(e4)
    assert.equal(e4.seq, 4)
    assert.equal(e4.over, DEMO_SCRIPT[3].over)
    assert.equal(simB.isLeader(), true)
    assert.deepEqual(
      (await sharedStore.getBallsSince(DEMO_MATCH_ID, 0)).map((b) => b.seq),
      [1, 2, 3, 4],
    )
  })
})
