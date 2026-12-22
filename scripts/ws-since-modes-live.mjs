/**
 * Benchmarks 50 simultaneous WebSocket clients against a deployed Krikbuzz Live server
 * in two modes:
 *   1. No `since` query param -> starts from only the latest ball
 *   2. `since=0` query param   -> gap-free replay from ball 1 + live stream
 *
 * Also supports `--wait-new-deploy` so the first pass runs right when a fresh Render
 * deploy swaps in from a cold start (verified by `no-since` returning <= 1 initial ball).
 *
 * Usage:
 *   node scripts/ws-since-modes-live.mjs https://krikbuzzlive-bntu.onrender.com --frontend=https://krikbuzzlivebc.vercel.app [--wait-new-deploy] [--warm-too]
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const WebSocket = require('../backend/node_modules/ws/index.js')

const args = process.argv.slice(2)
const rawBackend = args.find((a) => !a.startsWith('--'))
const rawFrontend = args.find((a) => a.startsWith('--frontend='))?.slice('--frontend='.length)
const waitNewDeploy = args.includes('--wait-new-deploy')
const warmToo = args.includes('--warm-too')

if (!rawBackend) {
  console.error(
    'Usage: node scripts/ws-since-modes-live.mjs <backend-url> [--frontend=<origin>] [--wait-new-deploy] [--warm-too]',
  )
  process.exit(1)
}

const backendBase = rawBackend.trim().replace(/\/$/, '')
const backendUrl = new URL(backendBase)
const wsProtocol = backendUrl.protocol === 'https:' ? 'wss:' : 'ws:'
const wsUrl = `${wsProtocol}//${backendUrl.host}/ws`
const originHeader = rawFrontend ? new URL(rawFrontend).origin : backendUrl.origin

const CLIENT_COUNT = 50
const LIVE_ROUNDS = 3

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return Number(sorted[Math.max(0, idx)].toFixed(2))
}

function summarize(values) {
  if (values.length === 0) return { count: 0, p50: 0, p95: 0, max: 0, min: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  return {
    count: sorted.length,
    min: Number(sorted[0].toFixed(2)),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  }
}

async function fetchLatestMatchInfo() {
  const res = await fetch(`${backendBase}/api/matches`, {
    headers: { Origin: originHeader },
  })
  assert.equal(res.status, 200, `GET /api/matches failed with HTTP ${res.status}`)
  const data = await res.json()
  const demo = data.matches?.find((m) => m.id === 'demo')
  assert.ok(demo, 'demo match missing in GET /api/matches')
  return demo
}

async function runNoSinceBurst(label) {
  const demoBefore = await fetchLatestMatchInfo()
  const expectedMinLatest = demoBefore.latestSeq ?? 0
  const startedAt = Date.now()
  const arrivalsBySeq = new Map()
  const clients = []

  await Promise.all(
    Array.from({ length: CLIENT_COUNT }, (_, idx) => {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?matchId=demo`, {
          headers: { Origin: originHeader },
          perMessageDeflate: false,
        })
        const state = {
          idx,
          ws,
          openedAt: 0,
          firstBallAt: null,
          initialSeq: null,
          seqs: [],
          duplicates: 0,
          outOfOrder: 0,
          lastSeq: 0,
        }
        clients.push(state)

        const timer = setTimeout(() => reject(new Error(`no-since client ${idx} open timeout`)), 20_000)
        ws.once('open', () => {
          state.openedAt = Date.now()
          clearTimeout(timer)
          resolve()
        })
        ws.once('error', (err) => {
          clearTimeout(timer)
          reject(err)
        })
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw))
          if (msg.type !== 'ball' || typeof msg.seq !== 'number') return
          const now = Date.now()
          if (state.firstBallAt === null) {
            state.firstBallAt = now
            state.initialSeq = msg.seq
          }
          if (state.seqs.includes(msg.seq)) state.duplicates += 1
          if (msg.seq <= state.lastSeq) state.outOfOrder += 1
          state.lastSeq = Math.max(state.lastSeq, msg.seq)
          state.seqs.push(msg.seq)

          let arr = arrivalsBySeq.get(msg.seq)
          if (!arr) {
            arr = []
            arrivalsBySeq.set(msg.seq, arr)
          }
          arr.push({ clientIdx: idx, receivedAt: now, createdAt: Date.parse(msg.createdAt) })
        })
      })
    }),
  )

  // Wait briefly (1.2s) to ensure no old-server full-history dump arrives after connect
  await new Promise((r) => setTimeout(r, 1200))
  const preLiveCounts = clients.map((c) => c.seqs.length)
  const initialSeqs = clients.map((c) => c.initialSeq ?? 0)
  const cutoffSeq = Math.max(expectedMinLatest, ...initialSeqs)

  // Wait for LIVE_ROUNDS live balls delivered to all 50 clients after cutoffSeq
  let completedLiveSeqs = []
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    completedLiveSeqs = Array.from(arrivalsBySeq.entries())
      .filter(([seq, arr]) => seq > cutoffSeq && arr.length === CLIENT_COUNT)
      .map(([seq]) => seq)
      .sort((a, b) => a - b)
    if (completedLiveSeqs.length >= LIVE_ROUNDS) break
    await new Promise((r) => setTimeout(r, 100))
  }

  assert.ok(
    completedLiveSeqs.length >= LIVE_ROUNDS,
    `[${label}] Expected >=${LIVE_ROUNDS} live balls across 50 no-since clients; got ${completedLiveSeqs.length}`,
  )

  const catchupTotalMs = clients.map((c) => (c.firstBallAt ?? Date.now()) - startedAt)
  const catchupAfterOpenMs = clients.map((c) => (c.firstBallAt ?? Date.now()) - c.openedAt)
  const connectMs = clients.map((c) => c.openedAt - startedAt)
  const spreads = []
  const delayVsCreated = []
  let lateOver1sSpread = 0
  let lateOver1sCreated = 0

  for (const seq of completedLiveSeqs) {
    const arrivals = arrivalsBySeq.get(seq)
    const times = arrivals.map((a) => a.receivedAt).sort((a, b) => a - b)
    const minT = times[0]
    const spread = times[times.length - 1] - minT
    spreads.push(spread)
    if (spread > 1000) lateOver1sSpread += 1
    for (const a of arrivals) {
      if (a.receivedAt - minT > 1000) {
        // Counted per arrival spread above via lateOver1sSpread
      }
      if (Number.isFinite(a.createdAt)) {
        const delta = a.receivedAt - a.createdAt
        delayVsCreated.push(delta)
        if (delta > 1000) lateOver1sCreated += 1
      }
    }
  }

  // Keep client 0 if caller wants it as a canary, otherwise close all
  const canaryClient = clients[0]
  for (let i = 1; i < clients.length; i += 1) {
    clients[i].ws.close()
  }

  const maxPreLiveBalls = Math.max(...preLiveCounts)
  const duplicates = clients.reduce((s, c) => s + c.duplicates, 0)
  const outOfOrder = clients.reduce((s, c) => s + c.outOfOrder, 0)

  return {
    summary: {
      mode: 'no-since',
      label,
      clients: CLIENT_COUNT,
      expectedMinLatest,
      maxInitialBallsBeforeLiveWindow: maxPreLiveBalls,
      initialSeqRange: [Math.min(...initialSeqs), Math.max(...initialSeqs)],
      wsConnectMs: summarize(connectMs),
      catchupAfterOpenMs: summarize(catchupAfterOpenMs),
      catchupTotalMs: summarize(catchupTotalMs),
      liveBallsMeasured: completedLiveSeqs,
      liveSpreadMs: summarize(spreads),
      liveVsCreatedAtMs: summarize(delayVsCreated),
      liveRoundsSpreadOver1s: lateOver1sSpread,
      liveArrivalsOver1sVsCreatedAt: lateOver1sCreated,
      duplicates,
      outOfOrder,
    },
    canaryClient,
  }
}

async function runSinceZeroBurst(label, externalCanary) {
  const demoBefore = await fetchLatestMatchInfo()
  const targetCatchupSeq = Math.max(1, demoBefore.latestSeq ?? 1)
  const canaryArrivals = new Map() // seq -> { receivedAt, createdAt }

  const onCanaryMsg = (raw) => {
    try {
      const msg = JSON.parse(String(raw))
      if (msg.type !== 'ball' || typeof msg.seq !== 'number') return
      if (!canaryArrivals.has(msg.seq)) {
        canaryArrivals.set(msg.seq, { receivedAt: Date.now(), createdAt: Date.parse(msg.createdAt) })
      }
    } catch {
      /* ignore */
    }
  }

  if (externalCanary && externalCanary.ws.readyState === WebSocket.OPEN) {
    externalCanary.ws.on('message', onCanaryMsg)
  }

  const startedAt = Date.now()
  const arrivalsBySeq = new Map()
  const clients = []

  await Promise.all(
    Array.from({ length: CLIENT_COUNT }, (_, idx) => {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?matchId=demo&since=0`, {
          headers: { Origin: originHeader },
          perMessageDeflate: false,
        })
        const state = {
          idx,
          ws,
          openedAt: 0,
          catchupAt: null,
          seqs: [],
          expectedNext: 1,
          gaps: 0,
          duplicates: 0,
          outOfOrder: 0,
          lastSeq: 0,
        }
        clients.push(state)

        const timer = setTimeout(() => reject(new Error(`since=0 client ${idx} open timeout`)), 30_000)
        ws.once('open', () => {
          state.openedAt = Date.now()
          clearTimeout(timer)
          resolve()
        })
        ws.once('error', (err) => {
          clearTimeout(timer)
          reject(err)
        })
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw))
          if (msg.type !== 'ball' || typeof msg.seq !== 'number') return
          const now = Date.now()
          if (state.seqs.includes(msg.seq)) state.duplicates += 1
          if (msg.seq <= state.lastSeq) state.outOfOrder += 1
          if (msg.seq > state.expectedNext) state.gaps += msg.seq - state.expectedNext
          state.expectedNext = Math.max(state.expectedNext, msg.seq + 1)
          state.lastSeq = Math.max(state.lastSeq, msg.seq)
          state.seqs.push(msg.seq)
          if (state.catchupAt === null && msg.seq >= targetCatchupSeq) {
            state.catchupAt = now
          }

          let arr = arrivalsBySeq.get(msg.seq)
          if (!arr) {
            arr = []
            arrivalsBySeq.set(msg.seq, arr)
          }
          arr.push({ clientIdx: idx, receivedAt: now, createdAt: Date.parse(msg.createdAt) })
        })
      })
    }),
  )

  // Wait for ALL 50 clients to catch up to targetCatchupSeq + receive LIVE_ROUNDS balls after maxCatchupSeq
  const catchupDeadline = Date.now() + 120_000
  while (Date.now() < catchupDeadline) {
    if (clients.every((c) => c.catchupAt !== null)) break
    await new Promise((r) => setTimeout(r, 150))
  }
  assert.ok(
    clients.every((c) => c.catchupAt !== null),
    `[${label}] Timed out waiting for all 50 since=0 clients to reach seq ${targetCatchupSeq} (min=${Math.min(...clients.map((c) => c.lastSeq))})`,
  )

  const maxTipAtCatchup = Math.max(...clients.map((c) => c.lastSeq))
  let completedLiveSeqs = []
  const liveDeadline = Date.now() + 30_000
  while (Date.now() < liveDeadline) {
    completedLiveSeqs = Array.from(arrivalsBySeq.entries())
      .filter(([seq, arr]) => seq > maxTipAtCatchup && arr.length === CLIENT_COUNT)
      .map(([seq]) => seq)
      .sort((a, b) => a - b)
    if (completedLiveSeqs.length >= LIVE_ROUNDS) break
    await new Promise((r) => setTimeout(r, 150))
  }

  assert.ok(
    completedLiveSeqs.length >= LIVE_ROUNDS,
    `[${label}] Expected >=${LIVE_ROUNDS} post-catchup live balls across 50 since=0 clients; got ${completedLiveSeqs.length}`,
  )

  const catchupTotalMs = clients.map((c) => (c.catchupAt ?? Date.now()) - startedAt)
  const catchupAfterOpenMs = clients.map((c) => (c.catchupAt ?? Date.now()) - c.openedAt)
  const connectMs = clients.map((c) => c.openedAt - startedAt)

  // Measure:
  // A) Live balls emitted DURING catchup (seq > targetCatchupSeq && <= maxTipAtCatchup) vs canary
  const duringCatchupSeqs = Array.from(canaryArrivals.keys())
    .filter((seq) => seq > targetCatchupSeq && seq <= maxTipAtCatchup)
    .sort((a, b) => a - b)
  const duringCatchupDelaysVsCanary = []
  const canaryDuringCatchupVsCreated = []
  let duringCatchupOver1s = 0
  for (const seq of duringCatchupSeqs) {
    const canary = canaryArrivals.get(seq)
    if (canary && Number.isFinite(canary.createdAt)) {
      canaryDuringCatchupVsCreated.push(canary.receivedAt - canary.createdAt)
    }
    const arrivals = arrivalsBySeq.get(seq) ?? []
    for (const a of arrivals) {
      const delta = a.receivedAt - canary.receivedAt
      duringCatchupDelaysVsCanary.push(delta)
      if (delta > 1000) duringCatchupOver1s += 1
    }
  }

  // B) Steady-state live balls after all 50 clients caught up (seq > maxTipAtCatchup)
  const postSpread = []
  const postVsCanary = []
  const postVsCreated = []
  let postOver1sVsCanary = 0
  let postOver1sSpread = 0
  for (const seq of completedLiveSeqs) {
    const arrivals = arrivalsBySeq.get(seq)
    const times = arrivals.map((a) => a.receivedAt).sort((a, b) => a - b)
    const spread = times[times.length - 1] - times[0]
    postSpread.push(spread)
    if (spread > 1000) postOver1sSpread += 1
    const canary = canaryArrivals.get(seq)
    for (const a of arrivals) {
      if (canary && typeof canary.receivedAt === 'number') {
        const d = a.receivedAt - canary.receivedAt
        postVsCanary.push(d)
        if (d > 1000) postOver1sVsCanary += 1
      }
      if (Number.isFinite(a.createdAt)) {
        postVsCreated.push(a.receivedAt - a.createdAt)
      }
    }
  }

  if (externalCanary && externalCanary.ws.readyState === WebSocket.OPEN) {
    externalCanary.ws.off('message', onCanaryMsg)
    externalCanary.ws.close()
  }
  for (const c of clients) {
    c.ws.close()
  }

  // Cross-check against persisted DB balls to verify 0 missed DB balls across all 50 clients.
  const dbRes = await fetch(`${backendBase}/api/matches/demo/balls?since=0`, {
    headers: { Origin: originHeader },
  })
  assert.equal(dbRes.status, 200, 'Failed to fetch DB balls for completeness check')
  const dbJson = await dbRes.json()
  const dbSeqsUpToTarget = (dbJson.balls ?? [])
    .map((b) => b.seq)
    .filter((s) => typeof s === 'number' && s <= targetCatchupSeq)
  let missingFromDbTotal = 0
  for (const c of clients) {
    const set = new Set(c.seqs)
    for (const s of dbSeqsUpToTarget) {
      if (!set.has(s)) missingFromDbTotal += 1
    }
  }

  const duplicates = clients.reduce((s, c) => s + c.duplicates, 0)
  const outOfOrder = clients.reduce((s, c) => s + c.outOfOrder, 0)
  const gaps = clients.reduce((s, c) => s + c.gaps, 0)
  const firstSeqs = clients.map((c) => c.seqs[0] ?? 0)
  const minReceivedCount = Math.min(...clients.map((c) => c.seqs.length))

  return {
    mode: 'since=0',
    label,
    clients: CLIENT_COUNT,
    targetCatchupSeq,
    dbExpectedCountUpToTarget: dbSeqsUpToTarget.length,
    missingFromDbTotal,
    firstSeqRange: [Math.min(...firstSeqs), Math.max(...firstSeqs)],
    minBallsReceivedPerClient: minReceivedCount,
    wsConnectMs: summarize(connectMs),
    catchupAfterOpenMs: summarize(catchupAfterOpenMs),
    catchupTotalMs: summarize(catchupTotalMs),
    duringCatchupLiveSeqs: duringCatchupSeqs,
    canaryDuringCatchupVsCreatedMs: summarize(canaryDuringCatchupVsCreated),
    duringCatchupVsCanaryMs: summarize(duringCatchupDelaysVsCanary),
    duringCatchupOver1sArrivals: duringCatchupOver1s,
    postCatchupLiveSeqs: completedLiveSeqs,
    postCatchupSpreadMs: summarize(postSpread),
    postCatchupVsCanaryMs: summarize(postVsCanary),
    postCatchupVsCreatedAtMs: summarize(postVsCreated),
    postCatchupRoundsSpreadOver1s: postOver1sSpread,
    postCatchupOver1sVsCanaryArrivals: postOver1sVsCanary,
    duplicates,
    outOfOrder,
    gaps,
  }
}

async function main() {
  if (waitNewDeploy) {
    // Poll using a lightweight 1-client no-since check every 5s until it returns <= 2 balls
    // over 1.2s (proving the new deployment replaced the old since=0 default).
    console.log('Waiting for new Render deployment to swap in (probing no-since behavior)...')
    const waitDeadline = Date.now() + 300_000
    while (Date.now() < waitDeadline) {
      let count = 0
      try {
        count = await new Promise((resolve) => {
          const ws = new WebSocket(`${wsUrl}?matchId=demo`, {
            headers: { Origin: originHeader },
            perMessageDeflate: false,
          })
          let timer = setTimeout(() => {
            ws.close()
            resolve(count)
          }, 1200)
          ws.on('message', (raw) => {
            const msg = JSON.parse(String(raw))
            if (msg.type === 'ball') count += 1
            if (count > 3) {
              clearTimeout(timer)
              ws.close()
              resolve(count)
            }
          })
          ws.once('error', () => {
            clearTimeout(timer)
            resolve(999)
          })
        })
      } catch {
        count = 999
      }
      if (count >= 1 && count <= 2) {
        console.log(`New Render instance detected! (single no-since probe received ${count} ball(s))`)
        break
      }
      await new Promise((r) => setTimeout(r, 5000))
    }
  }

  const label1 = waitNewDeploy ? 'cold-start-deploy' : 'run-1'
  console.log(`\n=== Running Mode 2 (no since) [${label1}] ===`)
  const noSince1 = await runNoSinceBurst(label1)
  console.log(JSON.stringify(noSince1.summary, null, 2))

  console.log(`\n=== Running Mode 1 (since=0) [${label1}] ===`)
  const sinceZero1 = await runSinceZeroBurst(label1, noSince1.canaryClient)
  console.log(JSON.stringify(sinceZero1, null, 2))

  if (warmToo) {
    await new Promise((r) => setTimeout(r, 1500))
    console.log('\n=== Running Mode 2 (no since) [warm-cache] ===')
    const noSinceWarm = await runNoSinceBurst('warm-cache')
    console.log(JSON.stringify(noSinceWarm.summary, null, 2))

    console.log('\n=== Running Mode 1 (since=0) [warm-cache] ===')
    const sinceZeroWarm = await runSinceZeroBurst('warm-cache', noSinceWarm.canaryClient)
    console.log(JSON.stringify(sinceZeroWarm, null, 2))
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
