import type {
  BallEvent,
  BatterStat,
  BowlerStat,
  MatchSummary,
  ScoreboardSnapshot,
  StoredBall,
} from '../types.js'
import { DEMO_FIRST_INNINGS_SCORE, DEMO_MATCH_ID, DEMO_TARGET, DEMO_TOTAL_OVERS } from './script.js'

interface BatterAccumulator {
  name: string
  dismissal: string
  runs: number
  balls: number
  fours: number
  sixes: number
  notOut: boolean
}

interface BowlerAccumulator {
  name: string
  legalBalls: number
  runs: number
  wickets: number
  maidens: number
  overRuns: Map<number, number>
  overLegalBalls: Map<number, number>
}

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`
}

export function calculateScoreboard(
  cycleBalls: readonly StoredBall[],
  target = DEMO_TARGET,
  totalOvers = DEMO_TOTAL_OVERS,
): ScoreboardSnapshot {
  let runs = 0
  let wickets = 0
  let legalBalls = 0
  let wides = 0
  let noballs = 0
  let byes = 0
  let legbyes = 0
  let partnershipRuns = 0
  let partnershipBalls = 0

  const batterMap = new Map<string, BatterAccumulator>()
  const bowlerMap = new Map<string, BowlerAccumulator>()
  const fallOfWickets: string[] = []
  const overRunsMap = new Map<number, number>()

  const getBatter = (name: string): BatterAccumulator => {
    let entry = batterMap.get(name)
    if (!entry) {
      entry = { name, dismissal: 'not out', runs: 0, balls: 0, fours: 0, sixes: 0, notOut: true }
      batterMap.set(name, entry)
    }
    return entry
  }

  const getBowler = (name: string): BowlerAccumulator => {
    let entry = bowlerMap.get(name)
    if (!entry) {
      entry = {
        name,
        legalBalls: 0,
        runs: 0,
        wickets: 0,
        maidens: 0,
        overRuns: new Map(),
        overLegalBalls: new Map(),
      }
      bowlerMap.set(name, entry)
    }
    return entry
  }

  for (const ball of cycleBalls) {
    const totalBallRuns = ball.runs + ball.extras
    runs += totalBallRuns

    if (ball.extraType === 'wide') wides += ball.extras
    if (ball.extraType === 'noball') noballs += ball.extras
    if (ball.extraType === 'bye') byes += ball.extras
    if (ball.extraType === 'legbye') legbyes += ball.extras
    if (ball.isLegal) legalBalls += 1

    overRunsMap.set(ball.overNumber, (overRunsMap.get(ball.overNumber) ?? 0) + totalBallRuns)

    const batter = getBatter(ball.batter)
    getBatter(ball.nonStriker)
    if (ball.extraType !== 'wide') {
      batter.balls += 1
    }
    batter.runs += ball.runs
    if (ball.runs === 4) batter.fours += 1
    if (ball.runs === 6) batter.sixes += 1

    // Under cricket laws, byes and leg-byes are team extras and do not count against the bowler.
    const bowlerConceded =
      ball.extraType === 'bye' || ball.extraType === 'legbye' ? ball.runs : totalBallRuns

    const bowler = getBowler(ball.bowler)
    bowler.runs += bowlerConceded
    if (ball.isLegal) {
      bowler.legalBalls += 1
      bowler.overLegalBalls.set(
        ball.overNumber,
        (bowler.overLegalBalls.get(ball.overNumber) ?? 0) + 1,
      )
    }
    bowler.overRuns.set(ball.overNumber, (bowler.overRuns.get(ball.overNumber) ?? 0) + bowlerConceded)

    partnershipRuns += totalBallRuns
    if (ball.isLegal) partnershipBalls += 1

    if (ball.isWicket) {
      wickets = Math.min(10, wickets + 1)
      batter.notOut = false
      batter.dismissal = ball.dismissal ?? `b ${ball.bowler}`
      bowler.wickets += 1
      fallOfWickets.push(`${runs}/${wickets}`)
      partnershipRuns = 0
      partnershipBalls = 0
    }
  }

  for (const bowler of bowlerMap.values()) {
    let maidens = 0
    for (const [overNum, bowled] of bowler.overLegalBalls.entries()) {
      if (bowled === 6 && (bowler.overRuns.get(overNum) ?? 0) === 0) {
        maidens += 1
      }
    }
    bowler.maidens = maidens
  }

  const maxLegalBalls = totalOvers * 6
  const ballsRemaining = Math.max(0, maxLegalBalls - legalBalls)
  const runsNeeded = Math.max(0, target - runs)
  const runRate = legalBalls > 0 ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0
  const requiredRate =
    runsNeeded > 0 && ballsRemaining > 0
      ? Number(((runsNeeded * 6) / ballsRemaining).toFixed(2))
      : 0

  let statusText: string
  if (cycleBalls.length === 0) {
    statusText = `India need ${target} runs in ${maxLegalBalls} balls`
  } else if (runs >= target) {
    statusText = `India won by ${Math.max(1, 10 - wickets)} wickets`
  } else if (ballsRemaining === 0 || wickets >= 10) {
    statusText = runs === target - 1 ? 'Match tied' : `Australia won by ${target - 1 - runs} runs`
  } else {
    statusText = `India need ${runsNeeded} ${runsNeeded === 1 ? 'run' : 'runs'} in ${ballsRemaining} ${ballsRemaining === 1 ? 'ball' : 'balls'}`
  }

  const batters: BatterStat[] = Array.from(batterMap.values()).map((b) => ({
    name: b.name,
    dismissal: b.dismissal,
    runs: b.runs,
    balls: b.balls,
    fours: b.fours,
    sixes: b.sixes,
    strikeRate: b.balls > 0 ? ((b.runs * 100) / b.balls).toFixed(2) : '0.00',
    notOut: b.notOut,
  }))

  const bowlers: BowlerStat[] = Array.from(bowlerMap.values()).map((b) => ({
    name: b.name,
    overs: formatOvers(b.legalBalls),
    maidens: b.maidens,
    runs: b.runs,
    wickets: b.wickets,
    economy: b.legalBalls > 0 ? ((b.runs * 6) / b.legalBalls).toFixed(2) : '0.00',
  }))

  const latest = cycleBalls.at(-1)
  const maxOverIndex = overRunsMap.size > 0 ? Math.max(...overRunsMap.keys()) : -1
  const overTotals: number[] = []
  for (let i = 0; i <= maxOverIndex; i += 1) {
    overTotals.push(overRunsMap.get(i) ?? 0)
  }

  return {
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    totalOvers,
    runRate,
    requiredRate: runs >= target ? null : requiredRate,
    target,
    runsNeeded,
    ballsRemaining,
    partnership: { runs: partnershipRuns, balls: partnershipBalls },
    extras: { total: wides + noballs + byes + legbyes, wides, noballs, byes, legbyes },
    striker: latest?.batter ?? 'Rohit Sharma',
    nonStriker: latest?.nonStriker ?? 'Shubman Gill',
    currentBowler: latest?.bowler ?? 'Mitchell Starc',
    statusText,
    batters,
    bowlers,
    fallOfWickets,
    overTotals,
  }
}

export function toBallEvent(ball: StoredBall, scoreboard: ScoreboardSnapshot): BallEvent {
  return {
    ...ball,
    type: 'ball',
    totalRuns: ball.runs + ball.extras,
    scoreboard,
  }
}

export function buildDemoMatchSummary(
  cycleBalls: readonly StoredBall[],
  lastSeq: number,
  cycle: number,
): MatchSummary {
  const scoreboard = calculateScoreboard(cycleBalls)
  return {
    id: DEMO_MATCH_ID,
    type: 'Live',
    event: 'ICC Men’s T20 World Cup · Live Feed',
    venue: 'Daren Sammy Cricket Ground, St Lucia',
    a: 'IND',
    b: 'AUS',
    teamAName: 'India',
    teamBName: 'Australia',
    sa: `${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs})`,
    sb: DEMO_FIRST_INNINGS_SCORE,
    status: scoreboard.statusText,
    latestSeq: lastSeq,
    currentCycle: cycle,
    source: 'demo',
    scoreboard,
  }
}

export const STATIC_MATCHES: readonly MatchSummary[] = [
  {
    id: 'eng-sa',
    type: 'Live',
    event: 'ICC Men’s T20 World Cup',
    venue: 'Kensington Oval, Barbados',
    a: 'ENG',
    b: 'SA',
    teamAName: 'England',
    teamBName: 'South Africa',
    sa: '142/3 (15.4)',
    sb: '—',
    status: 'South Africa elected to bowl',
    latestSeq: 0,
    currentCycle: 1,
    source: 'static',
  },
  {
    id: 'nz-pak',
    type: 'Upcoming',
    event: 'ICC Men’s T20 World Cup',
    venue: 'Brian Lara Stadium, Trinidad',
    a: 'NZ',
    b: 'PAK',
    teamAName: 'New Zealand',
    teamBName: 'Pakistan',
    sa: '',
    sb: '',
    status: 'Tomorrow · 7:30 PM IST',
    latestSeq: 0,
    currentCycle: 1,
    source: 'static',
  },
  {
    id: 'sl-wi',
    type: 'Result',
    event: 'ICC Men’s T20 World Cup',
    venue: 'Sir Vivian Richards Stadium, Antigua',
    a: 'SL',
    b: 'WI',
    teamAName: 'Sri Lanka',
    teamBName: 'West Indies',
    sa: '165/7 (20)',
    sb: '168/5 (19.2)',
    status: 'West Indies won by 5 wickets',
    latestSeq: 0,
    currentCycle: 1,
    source: 'static',
  },
]

export const KNOWN_MATCH_IDS = new Set<string>([
  DEMO_MATCH_ID,
  ...STATIC_MATCHES.map((m) => m.id),
])
