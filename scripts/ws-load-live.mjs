/**
 * Benchmarks 50 concurrent WebSocket clients + live reconnect against a deployed Krikbuzz Live server.
 *
 * Usage:
 *   node scripts/ws-load-live.mjs https://krikbuzzlive-bntu.onrender.com --frontend=https://krikbuzzlivebc.vercel.app
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const WebSocket = require('../backend/node_modules/ws/index.js')

const args = process.argv.slice(2)
const rawBackend = args.find((a) => !a.startsWith('--'))
const rawFrontend = args.find((a) => a.startsWith('--frontend='))?.slice('--frontend='.length)

if (!rawBackend) {
  console.error('Usage: node scripts/ws-load-live.mjs <backend-url> [--frontend=<origin>]')
  process.exit(1)
}

const backendBase = rawBackend.trim().replace(/\/$/, '')
const backendUrl = new URL(backendBase)
const wsProtocol = backendUrl.protocol === 'https:' ? 'wss:' : 'ws:'
const wsUrl = `${wsProtocol}//${backendUrl.host}/ws`
const originHeader = rawFrontend ? new URL(rawFrontend).origin : backendUrl.origin

const CLIENT_COUNT = 50
const RECONNECT_COUNT = 10
const LIVE_ROUNDS_TARGET = 3

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, idx)]
}

async function main() {
  const ballsRes = await fetch(`${backendBase}/api/matches/demo/balls?since=0`, {
    headers: { Origin: originHeader },
  })
  assert.equal(ballsRes.status, 200, `Failed to fetch baseline balls: ${ballsRes.status}`)
  const ballsJson = await ballsRes.json()
  const startSince = ballsJson.balls.at(-1)?.seq ?? 0

  console.log(`Target WS: ${wsUrl} (Origin: ${originHeader}), starting since=${startSince}`)

  const clients = []
  const arrivalsBySeq = new Map() // seq -> array of { clientIdx, receivedAtMs, createdAtMs }

  const connectStartedAt = Date.now()
  await Promise.all(
    Array.from({ length: CLIENT_COUNT }, (_, idx) => {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?matchId=demo&since=${startSince}`, {
          headers: { Origin: originHeader },
          perMessageDeflate: false,
        })
        const state = {
          idx,
          ws,
          seqs: [],
          duplicates: 0,
          outOfOrder: 0,
          lastSeq: startSince,
          closedIntentionally: false,
        }
        clients.push(state)

        const openTimer = setTimeout(() => reject(new Error(`Client ${idx} timed out opening WS`)), 15_000)
        ws.once('open', () => {
          clearTimeout(openTimer)
          resolve()
        })
        ws.once('error', (err) => {
          clearTimeout(openTimer)
          reject(err)
        })
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw))
          if (msg.type !== 'ball' || typeof msg.seq !== 'number') return
          const now = Date.now()
          if (state.seqs.includes(msg.seq)) state.duplicates += 1
          if (msg.seq <= state.lastSeq) state.outOfOrder += 1
          state.lastSeq = Math.max(state.lastSeq, msg.seq)
          state.seqs.push(msg.seq)

          let arr = arrivalsBySeq.get(msg.seq)
          if (!arr) {
            arr = []
            arrivalsBySeq.set(msg.seq, arr)
          }
          arr.push({ clientIdx: idx, receivedAtMs: now, createdAtMs: Date.parse(msg.createdAt) })
        })
      })
    }),
  )
  const connectDurationMs = Date.now() - connectStartedAt
  console.log(`Connected ${CLIENT_COUNT}/${CLIENT_COUNT} concurrent WS clients in ${connectDurationMs}ms`)

  // Wait briefly so all 50 sockets complete initial server-side DB replay and enter 'live' state
  // before measuring steady-state broadcast fan-out spread.
  await new Promise((r) => setTimeout(r, 2500))
  const steadyCutoffSeq = Math.max(startSince, ...clients.map((c) => c.lastSeq))

  // Wait until at least LIVE_ROUNDS_TARGET steady-state deliveries (seq > steadyCutoffSeq) arrive at ALL 50 clients
  let completedSeqs = []
  const liveDeadline = Date.now() + 25_000
  while (Date.now() < liveDeadline) {
    completedSeqs = Array.from(arrivalsBySeq.entries())
      .filter(([seq, arr]) => seq > steadyCutoffSeq && arr.length === CLIENT_COUNT)
      .map(([seq]) => seq)
      .sort((a, b) => a - b)
    if (completedSeqs.length >= LIVE_ROUNDS_TARGET) break
    await new Promise((r) => setTimeout(r, 150))
  }

  assert.ok(
    completedSeqs.length >= LIVE_ROUNDS_TARGET,
    `Expected >=${LIVE_ROUNDS_TARGET} balls delivered to all ${CLIENT_COUNT} clients; got ${completedSeqs.length}`,
  )

  const spreads = []
  const perSeqSpreads = []
  const endToEndClockDeltas = []
  for (const seq of completedSeqs) {
    const arrivals = arrivalsBySeq.get(seq)
    const times = arrivals.map((a) => a.receivedAtMs).sort((a, b) => a - b)
    const spreadMs = times[times.length - 1] - times[0]
    spreads.push(spreadMs)
    perSeqSpreads.push({ seq, spreadMs })
    for (const a of arrivals) {
      if (Number.isFinite(a.createdAtMs)) {
        endToEndClockDeltas.push(a.receivedAtMs - a.createdAtMs)
      }
    }
  }
  spreads.sort((a, b) => a - b)
  endToEndClockDeltas.sort((a, b) => a - b)

  const totalDuplicates = clients.reduce((s, c) => s + c.duplicates, 0)
  const totalOutOfOrder = clients.reduce((s, c) => s + c.outOfOrder, 0)
  const maxDeliveredSeq = completedSeqs.at(-1)
  const expectedSet = new Set(completedSeqs)
  let missedTotal = 0
  for (const c of clients) {
    for (const s of expectedSet) {
      if (!c.seqs.includes(s)) missedTotal += 1
    }
  }

  // Reconnect phase: disconnect 10 clients, wait for 2 more live balls on remaining 40, then reconnect with since=reconnectSeq
  const reconnectGroup = clients.slice(0, RECONNECT_COUNT)
  const stayingGroup = clients.slice(RECONNECT_COUNT)
  const reconnectFromSeq = Math.max(...reconnectGroup.map((c) => c.lastSeq))

  for (const c of reconnectGroup) {
    c.closedIntentionally = true
    c.ws.close()
  }

  let postDisconnectSeq = reconnectFromSeq
  const gapDeadline = Date.now() + 20_000
  while (Date.now() < gapDeadline) {
    const minStayingSeq = Math.min(...stayingGroup.map((c) => c.lastSeq))
    if (minStayingSeq >= reconnectFromSeq + 2) {
      postDisconnectSeq = minStayingSeq
      break
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  assert.ok(postDisconnectSeq >= reconnectFromSeq + 2, 'Expected >=2 balls emitted while 10 clients were disconnected')

  const reconnectResults = await Promise.all(
    reconnectGroup.map((c) => {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?matchId=demo&since=${c.lastSeq}`, {
          headers: { Origin: originHeader },
          perMessageDeflate: false,
        })
        const replayed = []
        let dup = 0
        const startAt = Date.now()
        const timer = setTimeout(
          () => reject(new Error(`Reconnect client ${c.idx} timeout (got ${replayed.join(',')})`)),
          15_000,
        )
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw))
          if (msg.type !== 'ball' || typeof msg.seq !== 'number') return
          if (replayed.includes(msg.seq) || c.seqs.includes(msg.seq)) dup += 1
          replayed.push(msg.seq)
          // Confirm at least all missed balls + 1 subsequent live ball arrived
          if (msg.seq >= postDisconnectSeq + 1) {
            clearTimeout(timer)
            ws.close()
            resolve({ idx: c.idx, since: c.lastSeq, replayed, dup, ms: Date.now() - startAt })
          }
        })
        ws.once('error', (err) => {
          clearTimeout(timer)
          reject(err)
        })
      })
    }),
  )

  for (const c of stayingGroup) {
    c.ws.close()
  }

  let reconnectMissed = 0
  let reconnectDuplicates = 0
  let reconnectOutOfOrder = 0
  for (const r of reconnectResults) {
    reconnectDuplicates += r.dup
    for (let i = 1; i < r.replayed.length; i += 1) {
      if (r.replayed[i] !== r.replayed[i - 1] + 1) {
        reconnectOutOfOrder += 1
      }
    }
    const expectedCount = r.replayed.at(-1) - r.since
    if (r.replayed.length !== expectedCount) {
      reconnectMissed += Math.max(0, expectedCount - r.replayed.length)
    }
  }

  // Query GET /api/matches on the backend to inspect Render's server-side fan-out metrics for those exact seqs
  let serverSamples = []
  try {
    const metaRes = await fetch(`${backendBase}/api/matches`, { headers: { Origin: originHeader } })
    if (metaRes.ok) {
      const metaJson = await metaRes.json()
      const recent = metaJson?.wsMetrics?.recentBroadcasts ?? []
      serverSamples = recent.filter((s) => expectedSet.has(s.seq))
    }
  } catch {
    /* Non-fatal if metrics unavailable */
  }

  const srvP50 = serverSamples.map((s) => s.p50SendMs).sort((a, b) => a - b)
  const srvP95 = serverSamples.map((s) => s.p95SendMs).sort((a, b) => a - b)
  const srvMax = serverSamples.map((s) => s.maxSendMs).sort((a, b) => a - b)
  const srvSerialize = serverSamples.map((s) => s.serializeMs).sort((a, b) => a - b)

  const summary = {
    targetWsUrl: wsUrl,
    origin: originHeader,
    clients: CLIENT_COUNT,
    connectDurationMs,
    liveSeqsVerified: completedSeqs,
    maxDeliveredSeq,
    serverSendSpreadMs: serverSamples.length
      ? {
          samplesMatched: serverSamples.length,
          serializeOnceMaxMs: srvSerialize.at(-1) ?? 0,
          p50: percentile(srvP50, 50),
          p95: percentile(srvP95, 95),
          max: srvMax.at(-1) ?? 0,
          perSeq: serverSamples,
        }
      : null,
    clientArrivalSpreadMs: {
      min: spreads[0] ?? 0,
      p50: percentile(spreads, 50),
      p95: percentile(spreads, 95),
      max: spreads.at(-1) ?? 0,
      perSeq: perSeqSpreads,
    },
    wallTimeFromCreatedAtMs: {
      min: endToEndClockDeltas[0] ?? null,
      p50: percentile(endToEndClockDeltas, 50),
      p95: percentile(endToEndClockDeltas, 95),
      max: endToEndClockDeltas.at(-1) ?? null,
    },
    missedBalls: missedTotal,
    duplicateBalls: totalDuplicates,
    outOfOrderBalls: totalOutOfOrder,
    reconnect: {
      clientsTested: RECONNECT_COUNT,
      replayedRangeFrom: reconnectFromSeq,
      toSeq: Math.max(...reconnectResults.map((r) => r.replayed.at(-1))),
      missedBalls: reconnectMissed,
      duplicateBalls: reconnectDuplicates,
      outOfOrderBalls: reconnectOutOfOrder,
      maxReconnectDurationMs: Math.max(...reconnectResults.map((r) => r.ms)),
    },
  }

  console.log(JSON.stringify(summary, null, 2))
  assert.equal(missedTotal, 0, 'Missed balls across 50 clients must be 0')
  assert.equal(totalDuplicates, 0, 'Duplicate balls across 50 clients must be 0')
  assert.equal(totalOutOfOrder, 0, 'Out-of-order balls across 50 clients must be 0')
  assert.equal(reconnectMissed, 0, 'Reconnect missed balls must be 0')
  assert.equal(reconnectDuplicates, 0, 'Reconnect duplicate balls must be 0')
  assert.equal(reconnectOutOfOrder, 0, 'Reconnect out-of-order balls must be 0')
}

main().catch((err) => {
  console.error('WS LOAD FAILED:', err)
  process.exit(1)
})
