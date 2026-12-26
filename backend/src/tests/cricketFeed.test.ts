import assert from 'node:assert/strict'
import http from 'node:http'
import { describe, it } from 'node:test'
import request from 'supertest'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { createLiveCricketFeed, mapCricApiMatch, mapCricScoreMatch } from '../matches/cricketFeed.js'
import { createInMemoryBallStore } from '../matches/store.js'
import { attachWebSocketServer } from '../ws.js'
import type { AuthService } from '../types.js'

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

describe('Live Cricket API feed (CricAPI / CricketData)', () => {
  it('maps Live, Upcoming, and Result matches including non-hardcoded teams', () => {
    const live = mapCricApiMatch({
      id: 'm-live-1',
      name: 'Bangladesh vs Afghanistan, 2nd T20I',
      matchType: 't20',
      status: 'Bangladesh need 18 runs in 12 balls',
      venue: 'Mirpur, Dhaka',
      teams: ['Bangladesh', 'Afghanistan'],
      score: [
        { r: 152, w: 7, o: 20, inning: 'Afghanistan Inning 1' },
        { r: 135, w: 4, o: 18, inning: 'Bangladesh Inning 1' },
      ],
      matchStarted: true,
      matchEnded: false,
    })

    assert.ok(live)
    assert.equal(live.type, 'Live')
    assert.equal(live.a, 'BAN')
    assert.equal(live.b, 'AFG')
    assert.equal(live.sa, '135/4 (18)')
    assert.equal(live.sb, '152/7 (20)')
    assert.equal(live.source, 'live-api')
    assert.equal(live.inningsScores?.length, 2)

    const upcoming = mapCricApiMatch({
      id: 'm-up-1',
      name: 'Royal Challengers Bengaluru vs Chennai Super Kings',
      matchType: 't20',
      status: 'Match not started yet',
      venue: 'Bengaluru',
      teams: ['Royal Challengers Bengaluru', 'Chennai Super Kings'],
      teamInfo: [
        { name: 'Royal Challengers Bengaluru', shortname: 'RCB' },
        { name: 'Chennai Super Kings', shortname: 'CSK' },
      ],
      matchStarted: false,
      matchEnded: false,
    })
    assert.ok(upcoming)
    assert.equal(upcoming.type, 'Upcoming')
    assert.equal(upcoming.a, 'RCB')
    assert.equal(upcoming.b, 'CSK')

    const commaInning = mapCricApiMatch({
      id: 'm-comma-1',
      name: 'Philippines vs Singapore',
      matchType: 't20',
      status: 'Philippines won by 6 wkts',
      teams: ['Philippines', 'Singapore'],
      score: [
        { r: 165, w: 5, o: 20, inning: 'singapore Inning 1' },
        { r: 167, w: 4, o: 19, inning: 'Philippines,Singapore Inning 1' },
      ],
      matchStarted: true,
      matchEnded: true,
    })
    assert.ok(commaInning)
    assert.equal(commaInning.sa, '167/4 (19)')
    assert.equal(commaInning.sb, '165/5 (20)')
  })

  it('caches external API responses and deduplicates concurrent GET /api/matches requests', async () => {
    let fetchCalls = 0
    let fakeNow = 1_000_000

    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1
      await new Promise((r) => setTimeout(r, 30))
      return new Response(
        JSON.stringify({
          status: 'success',
          data: [
            {
              id: 'real-live-uuid',
              name: 'Ireland vs Scotland, 1st T20I',
              matchType: 't20',
              status: 'Ireland opt to bat',
              venue: 'Dublin',
              teams: ['Ireland', 'Scotland'],
              score: [{ r: 48, w: 1, o: 5.2, inning: 'Ireland Inning 1' }],
              matchStarted: true,
              matchEnded: false,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const cricketFeed = createLiveCricketFeed({
      apiKey: 'test-cricket-key',
      cacheTtlMs: 90_000,
      fetchFn: mockFetch,
      now: () => fakeNow,
    })

    const app = createApp({
      authService: stubAuth,
      ballStore: createInMemoryBallStore(),
      cricketFeed,
    })

    // Fire 8 concurrent requests -> only 1 upstream CricAPI call.
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => request(app).get('/api/matches')),
    )
    assert.equal(fetchCalls, 1)
    assert.equal(responses[0].status, 200)
    assert.equal(responses[0].body.matches[0].id, 'demo')
    assert.equal(responses[0].body.matches[1].id, 'real-live-uuid')
    assert.equal(responses[0].body.matches[1].a, 'IRE')

    // Within 90s TTL -> served from cache (still 1 call).
    fakeNow += 45_000
    await request(app).get('/api/matches').expect(200)
    assert.equal(fetchCalls, 1)

    // Real match ID is recognized on /balls (returns empty array) while unknown returns 404.
    const realBalls = await request(app).get('/api/matches/real-live-uuid/balls')
    assert.equal(realBalls.status, 200)
    assert.deepEqual(realBalls.body, { balls: [] })

    const unknownBalls = await request(app).get('/api/matches/not-a-match/balls')
    assert.equal(unknownBalls.status, 404)

    // After TTL expires -> refreshes upstream once.
    fakeNow += 50_000
    await request(app).get('/api/matches').expect(200)
    assert.equal(fetchCalls, 2)
  })

  it('falls back cleanly to demo + static fixtures when CricAPI fails or returns failure status', async () => {
    const failingFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ status: 'failure', reason: 'Blocked for today' }), { status: 200 })

    const cricketFeed = createLiveCricketFeed({
      apiKey: 'test-cricket-key',
      fetchFn: failingFetch,
    })

    const app = createApp({
      authService: stubAuth,
      ballStore: createInMemoryBallStore(),
      cricketFeed,
    })

    const res = await request(app).get('/api/matches')
    assert.equal(res.status, 200)
    assert.equal(res.body.matches[0].id, 'demo')
    assert.ok(res.body.matches.length >= 4)
  })

  it('maps cricScore live, fixture, and result payloads with bracket codes and inningsScores', () => {
    const live = mapCricScoreMatch({
      id: 'cs-live-1',
      matchType: '',
      status: 'Day 4: 1st Session - England Lions lead by 249 runs',
      ms: 'live',
      t1: 'England Lions [ENGL]',
      t2: 'South Africa A [SA-A]',
      t1s: '122/6 (35.2)',
      t2s: '319/10 (97.2)',
      series: 'England Lions tour of South Africa, 2026',
    })

    assert.ok(live)
    assert.equal(live.type, 'Live')
    assert.equal(live.a, 'ENGL')
    assert.equal(live.b, 'SA-A')
    assert.equal(live.teamAName, 'England Lions')
    assert.equal(live.teamBName, 'South Africa A')
    assert.equal(live.sa, '122/6 (35.2)')
    assert.equal(live.sb, '319/10 (97.2)')
    assert.deepEqual(live.inningsScores, [
      { inning: 'England Lions', runs: 122, wickets: 6, overs: '35.2' },
      { inning: 'South Africa A', runs: 319, wickets: 10, overs: '97.2' },
    ])

    const upcoming = mapCricScoreMatch({
      id: 'cs-up-1',
      matchType: 't20',
      status: 'Match starts at Dec 28, 08:15 GMT',
      ms: 'fixture',
      t1: 'Adelaide Strikers [ADS]',
      t2: 'Brisbane Heat [BRH]',
      t1s: '',
      t2s: '',
      series: 'Big Bash League 2026-27',
    })
    assert.ok(upcoming)
    assert.equal(upcoming.type, 'Upcoming')
    assert.equal(upcoming.a, 'ADS')
    assert.equal(upcoming.b, 'BRH')
    assert.equal(upcoming.sa, '')
    assert.equal(upcoming.sb, '')
  })

  it('protects API quota on HTTP 429, enforces manual refresh cooldown, and transitions completed/delayed states', async () => {
    let calls = 0
    let fakeNow = 10_000_000
    let mode: 'live' | '429' | 'completed' = 'live'

    const mockFetch: typeof fetch = async () => {
      calls += 1
      if (mode === '429') {
        return new Response(JSON.stringify({ status: 'failure', reason: 'Rate limit' }), {
          status: 429,
          headers: { 'Retry-After': '120' },
        })
      }
      return new Response(
        JSON.stringify({
          status: 'success',
          info: { hitsToday: 34, hitsLimit: 100 },
          data: [
            {
              id: 'm1',
              ms: mode === 'completed' ? 'result' : 'live',
              t1: 'England Lions [ENGL]',
              t2: 'South Africa A [SA-A]',
              t1s: mode === 'completed' ? '250/10 (70)' : '130/6 (36)',
              t2s: '319/10 (97.2)',
              status: mode === 'completed' ? 'South Africa A won by 69 runs' : 'ENGL lead by 257 runs',
              series: 'Test Tour',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const cricketFeed = createLiveCricketFeed({
      apiKey: 'test-key',
      cacheTtlMs: 180_000,
      minRefreshIntervalMs: 30_000,
      fetchFn: mockFetch,
      now: () => fakeNow,
    })

    const app = createApp({
      authService: stubAuth,
      ballStore: createInMemoryBallStore(),
      cricketFeed,
    })

    // Initial fetch succeeds -> LIVE with hits metadata.
    const first = await request(app).get('/api/matches').expect(200)
    assert.equal(calls, 1)
    assert.equal(first.body.feedMeta.state, 'live')
    assert.equal(first.body.feedMeta.hitsToday, 34)
    assert.equal(first.body.feedMeta.hitsLimit, 100)

    // Manual refresh within 30s cooldown does NOT hit upstream again.
    fakeNow += 5_000
    await request(app).get('/api/matches?refresh=1').expect(200)
    assert.equal(calls, 1)

    // After 30s cooldown, manual refresh hits upstream once.
    fakeNow += 30_000
    mode = '429'
    const rateRes = await request(app).get('/api/matches?refresh=1').expect(200)
    assert.equal(calls, 2)
    assert.equal(rateRes.body.feedMeta.rateLimited, true)
    assert.equal(rateRes.body.feedMeta.state, 'error')
    // Cached match is preserved cleanly rather than crashing.
    assert.equal(rateRes.body.matches[1].id, 'm1')

    // Subsequent calls during Retry-After 120s backoff do NOT retry continuously.
    fakeNow += 60_000
    await request(app).get('/api/matches?refresh=1').expect(200)
    assert.equal(calls, 2)

    // After both Retry-After (120s) and cacheTtlMs (180s) expire, completed match transitions feedMeta.state to completed.
    fakeNow += 90_000
    mode = 'completed'
    const doneRes = await request(app).get('/api/matches').expect(200)
    assert.equal(calls, 3)
    assert.equal(doneRes.body.feedMeta.state, 'completed')
    assert.equal(doneRes.body.feedMeta.hasLiveMatches, false)

    // When hitsToday >= hitsLimit, quotaExhausted + stale are flagged and subsequent refreshes are blocked until UTC reset.
    fakeNow += 200_000
    mode = 'live'
    const mockQuotaFetch: typeof fetch = async () => {
      calls += 1
      return new Response(
        JSON.stringify({
          status: 'failure',
          reason: 'hits today exceeded hits limit',
          info: { hitsToday: 101, hitsLimit: 100 },
        }),
        { status: 200 },
      )
    }
    const exhaustedFeed = createLiveCricketFeed({
      apiKey: 'test-key',
      cacheTtlMs: 180_000,
      fetchFn: async (...args) => {
        if (calls === 3) return mockFetch(...args)
        return mockQuotaFetch(...args)
      },
      now: () => fakeNow,
    })
    const exApp = createApp({ authService: stubAuth, ballStore: createInMemoryBallStore(), cricketFeed: exhaustedFeed })
    await request(exApp).get('/api/matches').expect(200)
    fakeNow += 200_000
    const exRes = await request(exApp).get('/api/matches?refresh=1').expect(200)
    assert.equal(exRes.body.feedMeta.quotaExhausted, true)
    assert.equal(exRes.body.feedMeta.stale, true)
    assert.equal(exRes.body.matches[1].id, 'm1')
    const callsAtExhaustion = calls
    fakeNow += 30 * 60_000
    await request(exApp).get('/api/matches?refresh=1').expect(200)
    assert.equal(calls, callsAtExhaustion)
  })

  it('fails over automatically to alternative API key when primary key hits daily limit, then stops only when all keys are exhausted', async () => {
    let fakeNow = 20_000_000
    let key1Exhausted = true
    let key2Exhausted = false
    const seenUrls: string[] = []

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      seenUrls.push(url)
      if (url.includes('key-one') && key1Exhausted) {
        return new Response(
          JSON.stringify({ status: 'failure', reason: 'hits today exceeded hits limit', info: { hitsToday: 105, hitsLimit: 100 } }),
          { status: 200 },
        )
      }
      if (url.includes('key-two') && key2Exhausted) {
        return new Response(
          JSON.stringify({ status: 'failure', reason: 'Blocked for today', info: { hitsToday: 100, hitsLimit: 100 } }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          status: 'success',
          info: { hitsToday: 12, hitsLimit: 100 },
          data: [
            {
              id: 'm-live-alt',
              ms: 'live',
              t1: 'India [IND]',
              t2: 'Australia [AUS]',
              t1s: '88/2 (9.4)',
              t2s: '—',
              status: 'India opt to bat',
              series: 'T20 Series',
            },
          ],
        }),
        { status: 200 },
      )
    }

    const feed = createLiveCricketFeed({
      apiKeys: ['key-one', 'key-two'],
      cacheTtlMs: 180_000,
      minRefreshIntervalMs: 30_000,
      fetchFn: mockFetch,
      now: () => fakeNow,
    })

    // Key 1 fails quota -> seamlessly succeeds on Key 2 within the same getMatches() call.
    const matches = await feed.getMatches()
    assert.equal(matches.length, 1)
    assert.equal(matches[0].id, 'm-live-alt')
    assert.equal(seenUrls.length, 2)
    assert.equal(feed.getMeta().state, 'live')
    assert.equal(feed.getMeta().provider, 'CricketData.org (key 2/2)')
    assert.equal(feed.getMeta().hitsToday, 12)
    assert.equal(feed.getMeta().quotaExhausted, undefined)

    // Subsequent poll reuses healthy Key 2 without retrying cooled-down Key 1.
    fakeNow += 200_000
    await feed.getMatches()
    assert.equal(seenUrls.length, 3)
    assert.ok(seenUrls[2].includes('key-two'))

    // When Key 2 also exhausts -> quotaExhausted & stale become true, cached matches preserved, no further retries.
    fakeNow += 200_000
    key2Exhausted = true
    const staleMatches = await feed.getMatches()
    assert.equal(staleMatches[0].id, 'm-live-alt')
    assert.equal(feed.getMeta().quotaExhausted, true)
    assert.equal(feed.getMeta().stale, true)

    const countBefore = seenUrls.length
    fakeNow += 200_000
    await feed.getMatches({ forceRefresh: true })
    assert.equal(seenUrls.length, countBefore)
  })

  it('pushes updated matches over WebSocket via broadcastMatches', async () => {
    const ballStore = createInMemoryBallStore()
    const app = createApp({ authService: stubAuth, ballStore })
    const server = http.createServer(app)
    const hub = attachWebSocketServer(server, ballStore)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr !== 'string')

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`)
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve())
        ws.once('error', reject)
      })
      // Give initial replay tick a moment so state switches to live.
      await new Promise((r) => setTimeout(r, 30))

      const received = new Promise<{ type: string; matches: Array<{ id: string; sa: string }> }>((resolve) => {
        ws.on('message', (raw) => {
          const parsed = JSON.parse(String(raw))
          if (parsed.type === 'matches') resolve(parsed)
        })
      })

      hub.broadcastMatches([
        {
          id: 'cs-1',
          type: 'Live',
          event: 'T20 · Live Match',
          venue: 'Test Ground',
          a: 'IND',
          b: 'AUS',
          sa: '145/3 (15.2)',
          sb: '—',
          status: 'India batting',
          latestSeq: 0,
          currentCycle: 1,
          source: 'live-api',
        },
      ])

      const msg = await received
      assert.equal(msg.type, 'matches')
      assert.equal(msg.matches[0].id, 'cs-1')
      assert.equal(msg.matches[0].sa, '145/3 (15.2)')
      ws.close()
    } finally {
      await hub.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('enforces a hard daily cap well under 100 and resets on the next UTC day without affecting demo match', async () => {
    let fetchCalls = 0
    let apiDay = '2026-12-22'
    let apiHitsToday = 0
    let fakeNow = Date.UTC(2026, 11, 22, 10, 0, 0)

    const feed = createLiveCricketFeed({
      apiKey: 'cap-test-key',
      dailyCap: 2,
      cacheTtlMs: 1000,
      minRefreshIntervalMs: 1000,
      now: () => fakeNow,
      fetchFn: async () => {
        fetchCalls += 1
        const currentDay = new Date(fakeNow).toISOString().slice(0, 10)
        if (currentDay !== apiDay) {
          apiDay = currentDay
          apiHitsToday = 0
        }
        apiHitsToday += 1
        return new Response(
          JSON.stringify({
            status: 'success',
            info: { hitsToday: apiHitsToday, hitsLimit: 100 },
            data: [
              {
                id: 'real-cap-1',
                ms: 'live',
                t1: 'India [IND]',
                t2: 'New Zealand [NZ]',
                t1s: '120/2 (14.0)',
                t2s: '',
                status: 'India batting',
                series: ' bilateral T20I',
              },
            ],
          }),
          { status: 200 },
        )
      },
    })

    // First 2 calls succeed (cache TTL 1000ms)
    const first = await feed.getMatches()
    assert.equal(first.length, 1)
    assert.equal(fetchCalls, 1)
    assert.equal(feed.getMeta().quotaExhausted, undefined)

    fakeNow += 2000
    await feed.getMatches()
    assert.equal(fetchCalls, 2)
    assert.equal(feed.getMeta().quotaExhausted, true)
    assert.equal(feed.getMeta().stale, true)
    assert.equal(feed.getMeta().callsToday, 2)
    assert.equal(feed.getMeta().dailyCap, 2)

    // 3rd call same UTC day must NOT hit CricketData.org
    fakeNow += 5000
    const cached = await feed.getMatches({ forceRefresh: true })
    assert.equal(fetchCalls, 2)
    assert.equal(cached[0].id, 'real-cap-1')

    // Advancing to next UTC day resets cap cleanly
    fakeNow = Date.UTC(2026, 11, 23, 0, 5, 0)
    await feed.getMatches()
    assert.equal(fetchCalls, 3)
    assert.equal(feed.getMeta().quotaExhausted, undefined)
    assert.equal(feed.getMeta().callsToday, 1)
  })

  it('returns GET /api/matches with demo match in under 500ms during a 10-second CricketData delay and under failures/quota exhaustion', async () => {
    const ballStore = createInMemoryBallStore()
    let fetchCalls = 0
    let releaseSlowApi!: () => void
    const slowApiGate = new Promise<void>((resolve) => {
      releaseSlowApi = resolve
    })
    const slowFallbackTimer = setTimeout(releaseSlowApi, 10_000)
    slowFallbackTimer.unref?.()

    const slowFeed = createLiveCricketFeed({
      apiKey: 'slow-key',
      timeoutMs: 12_000,
      cacheTtlMs: 180_000,
      fetchFn: async () => {
        fetchCalls += 1
        await slowApiGate
        return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 })
      },
    })

    const app = createApp({ authService: stubAuth, ballStore, cricketFeed: slowFeed })
    const server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const t0 = Date.now()
      const res = await fetch(`${baseUrl}/api/matches`)
      const body = (await res.json()) as { matches: Array<{ id: string }> }
      const elapsedMs = Date.now() - t0

      assert.equal(res.status, 200)
      assert.ok(elapsedMs < 500, `Expected GET /api/matches < 500ms on 10s delay, took ${elapsedMs}ms`)
      assert.ok(body.matches.some((m) => m.id === 'demo'))

      // 50 concurrent clients opening the site trigger at most 1 shared API call across the cache window
      const burstStart = Date.now()
      const responses = await Promise.all(
        Array.from({ length: 50 }, async () => {
          const r = await fetch(`${baseUrl}/api/matches`)
          return { status: r.status, body: (await r.json()) as { matches: Array<{ id: string }> } }
        }),
      )
      const burstElapsedMs = Date.now() - burstStart

      assert.ok(burstElapsedMs < 500, `Expected 50 concurrent GET /api/matches < 500ms, took ${burstElapsedMs}ms`)
      assert.equal(fetchCalls, 1, `Expected 1 shared external fetch across 50 clients, got ${fetchCalls}`)
      for (const r of responses) {
        assert.equal(r.status, 200)
        assert.ok(r.body.matches.some((m) => m.id === 'demo'))
      }
    } finally {
      clearTimeout(slowFallbackTimer)
      releaseSlowApi()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    // Also verify failing & quota-exhausted feed returns demo match in <500ms
    const failingFeed = createLiveCricketFeed({
      apiKey: 'quota-key',
      fetchFn: async () =>
        new Response(JSON.stringify({ status: 'failure', reason: 'Blocked for today' }), { status: 200 }),
    })
    const failApp = createApp({ authService: stubAuth, ballStore, cricketFeed: failingFeed })
    const failStart = Date.now()
    const failRes = await request(failApp).get('/api/matches')
    assert.equal(failRes.status, 200)
    assert.ok(Date.now() - failStart < 500)
    assert.ok(failRes.body.matches.some((m: { id: string }) => m.id === 'demo'))
  })

  it('deduplicates 50 concurrent GET /api/matches clients to a single API call per cache window', async () => {
    const ballStore = createInMemoryBallStore()
    let fetchCalls = 0
    const feed = createLiveCricketFeed({
      apiKey: 'shared-cache-key',
      cacheTtlMs: 180_000,
      fetchFn: async () => {
        fetchCalls += 1
        await new Promise((r) => setTimeout(r, 40))
        return new Response(
          JSON.stringify({
            status: 'success',
            info: { hitsToday: 1, hitsLimit: 100 },
            data: [
              {
                id: 'real-shared-1',
                ms: 'live',
                t1: 'India [IND]',
                t2: 'England [ENG]',
                t1s: '88/1 (10.0)',
                t2s: '',
                status: 'India batting',
                series: 'Test Series',
              },
            ],
          }),
          { status: 200 },
        )
      },
    })

    const app = createApp({ authService: stubAuth, ballStore, cricketFeed: feed })
    const responses = await Promise.all(Array.from({ length: 50 }, () => request(app).get('/api/matches')))
    assert.equal(fetchCalls, 1)
    for (const r of responses) {
      assert.equal(r.status, 200)
      assert.ok(r.body.matches.some((m: { id: string }) => m.id === 'demo'))
      assert.ok(r.body.matches.some((m: { id: string }) => m.id === 'real-shared-1'))
    }
  })
})
