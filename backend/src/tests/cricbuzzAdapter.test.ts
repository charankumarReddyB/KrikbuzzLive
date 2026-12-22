import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createTemporaryBlacCricketAdapter,
  mapBlacDetailToScoreboard,
  mapBlacListItem,
} from '../matches/cricbuzzAdapter.js'

describe('Temporary blacff07/cricket-api adapter evaluation', () => {
  it('normalizes live-matches payload without fabricating scores when ongoing match title lacks score', () => {
    const ongoing = mapBlacListItem(
      {
        id: 179253,
        start_time: '9:00 PM LOCAL, 3:30 PM GMT, 9:00 PM IST',
        status: 'Live',
        teams: ['Punjab Golden Fighters', 'Maharashtra Super Strikers'],
        title: 'Punjab Golden Fighters vs Maharashtra Super Strikers, 105th Match, Group D - Live',
      },
      '2026-12-21T16:10:00.000Z',
    )

    assert.ok(ongoing)
    assert.equal(ongoing.id, '179253')
    assert.equal(ongoing.type, 'Live')
    assert.equal(ongoing.sa, '—')
    assert.equal(ongoing.sb, '—')
    assert.equal(ongoing.inningsScores, undefined)
  })

  it('normalizes detailed scorecard structure when present and flags zero ball-by-ball support', async () => {
    const scoreboard = mapBlacDetailToScoreboard({
      match_id: 139318,
      title: 'India vs Australia',
      status: 'India need 12 runs',
      current_score: { team: 'IND', runs: 140, wickets: 4, overs: 16.2 },
      run_rate: 8.57,
      batting: [{ name: 'Virat Kohli', runs: 54, balls: 34, fours: 6, sixes: 2, sr: 158.82 }],
      bowling: [{ name: 'Pat Cummins', overs: 3.2, maidens: 0, runs: 28, wickets: 1, econ: 8.4 }],
    })

    assert.ok(scoreboard)
    assert.equal(scoreboard.runs, 140)
    assert.equal(scoreboard.wickets, 4)
    assert.equal(scoreboard.legalBalls, 98)
    assert.equal(scoreboard.runRate, 8.57)
    assert.equal(scoreboard.batters[0].name, 'Virat Kohli')
    assert.equal(scoreboard.bowlers[0].name, 'Pat Cummins')

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/live-matches')) {
        return new Response(
          JSON.stringify({
            code: 200,
            success: true,
            data: {
              matches: [
                {
                  id: 179253,
                  status: 'Live',
                  teams: ['Punjab Golden Fighters', 'Maharashtra Super Strikers'],
                  title: 'Punjab Golden Fighters vs Maharashtra Super Strikers - Live',
                },
              ],
            },
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          code: 404,
          error: 'MATCH_NOT_FOUND',
          message: 'No match found with id 179253',
          success: false,
        }),
        { status: 404 },
      )
    }

    const adapter = createTemporaryBlacCricketAdapter({ fetchFn: mockFetch })
    const result = await adapter.evaluateFeed()
    assert.equal(result.supportsBallByBall, false)
    assert.equal(result.detailScoreboard, null)
    assert.equal(result.meta.stale, true)
    assert.equal(result.meta.error, 'No match found with id 179253')
  })
})
