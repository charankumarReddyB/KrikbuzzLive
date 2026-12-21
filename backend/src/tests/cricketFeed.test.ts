import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import request from 'supertest'
import { createApp } from '../app.js'
import { createLiveCricketFeed, mapCricApiMatch } from '../matches/cricketFeed.js'
import { createInMemoryBallStore } from '../matches/store.js'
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
})
