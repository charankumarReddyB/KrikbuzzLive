import crypto from 'node:crypto'
import type { Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { buildBallEventsSince, buildLatestBallEvent } from './matches/events.js'
import type { PubSubBus } from './matches/pubsub.js'
import { KNOWN_MATCH_IDS } from './matches/scoreboard.js'
import { DEMO_MATCH_ID } from './matches/script.js'
import type { CommentaryPayload } from './matches/commentary.js'
import { validateRequestOrigin } from './origins.js'
import type {
  BallEvent,
  BallStore,
  ChatMessage,
  ExternalFeedMeta,
  InningsSummary,
  MatchSummary,
  WsBroadcastSample,
  WsFanoutMetrics,
} from './types.js'

function pickPercentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return Number(sorted[Math.max(0, idx)].toFixed(3))
}

interface WsClient {
  ws: WebSocket
  matchId: string
  state: 'buffering' | 'live'
  lastSentSeq: number
  buffer: BallEvent[]
  isAlive: boolean
}

export interface WebSocketHubOptions {
  pubsub?: PubSubBus
  channelPrefix?: string
  allowedOrigins?: string[]
  heartbeatIntervalMs?: number
}

export interface WebSocketHub {
  broadcast(event: BallEvent): void
  broadcastLeaderboard(matchId: string): void
  broadcastChat(matchId: string, message: ChatMessage): void
  broadcastCommentary(matchId: string, commentary: CommentaryPayload): void
  broadcastSummary(matchId: string, summary: InningsSummary): void
  broadcastMatches(matches: MatchSummary[], feedMeta?: ExternalFeedMeta): void
  pruneReplayCacheBeforeCycle(matchId: string, minCycleToKeep: number): void
  getFanoutMetrics(): WsFanoutMetrics
  close(): Promise<void>
  clientCount(matchId?: string): number
}

const REPLAY_CHUNK_SIZE = 100
const REPLAY_BACKPRESSURE_BYTES = 262_144
const REPLAY_COALESCE_WINDOW_MS = 500

interface SerializedBallEntry {
  event: BallEvent
  serialized: string
}

interface MatchReplayCache {
  entries: SerializedBallEntry[]
  upToSeq: number
  latestEntry: SerializedBallEntry | null
  fullSynced: boolean
  lastIncrementalCheckMs: number
  lastLatestCheckMs: number
  pendingLiveEntries: SerializedBallEntry[]
  replaySyncPromise: Promise<void> | null
  latestSyncPromise: Promise<void> | null
}

function findEntriesAfterSeq(entries: readonly SerializedBallEntry[], since: number): SerializedBallEntry[] {
  if (since <= 0) return entries.slice()
  let lo = 0
  let hi = entries.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (entries[mid].event.seq <= since) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return entries.slice(lo)
}

function waitForSocketBackpressure(ws: WebSocket, maxWaitMs = 15): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ws.off('close', finish)
      resolve()
    }
    const timer = setTimeout(finish, maxWaitMs)
    ws.once('close', finish)
  })
}

export function parseSinceParam(raw: string | null): number {
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

export function parseSinceOption(raw: string | null): number | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return parseSinceParam(trimmed)
}

export function attachWebSocketServer(
  server: Server,
  ballStore: BallStore,
  options: WebSocketHubOptions = {},
): WebSocketHub {
  const allowedOrigins = options.allowedOrigins ?? []
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25_000
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    perMessageDeflate: false,
    verifyClient(info, done) {
      const verdict = validateRequestOrigin(info.origin || info.req.headers.origin, allowedOrigins, info.req)
      if (!verdict.allowed) {
        done(false, 403, 'Origin not allowed')
        return
      }
      done(true)
    },
  })
  const clientsByMatch = new Map<string, Set<WsClient>>()
  const replayCaches = new Map<string, MatchReplayCache>()
  const instanceId = crypto.randomUUID()
  const pubsub = options.pubsub
  const pubsubChannel = `${options.channelPrefix ?? 'krikbuzz'}:ws`
  const recentBroadcasts: WsBroadcastSample[] = []
  let unsubscribePubSub: (() => Promise<void>) | null = null

  function getReplayCache(matchId: string): MatchReplayCache {
    let cache = replayCaches.get(matchId)
    if (!cache) {
      cache = {
        entries: [],
        upToSeq: 0,
        latestEntry: null,
        fullSynced: false,
        lastIncrementalCheckMs: 0,
        lastLatestCheckMs: 0,
        pendingLiveEntries: [],
        replaySyncPromise: null,
        latestSyncPromise: null,
      }
      replayCaches.set(matchId, cache)
    }
    return cache
  }

  function recordLocalBallInCache(event: BallEvent, serialized: string): void {
    const cache = getReplayCache(event.matchId)
    const entry: SerializedBallEntry = { event, serialized }
    if (!cache.latestEntry || event.seq >= cache.latestEntry.event.seq) {
      cache.latestEntry = entry
      cache.lastLatestCheckMs = Date.now()
    }
    if (cache.replaySyncPromise || !cache.fullSynced) {
      cache.pendingLiveEntries.push(entry)
      if (cache.pendingLiveEntries.length > 500) {
        cache.pendingLiveEntries.shift()
      }
      return
    }
    if (event.seq === cache.upToSeq + 1) {
      cache.entries.push(entry)
      cache.upToSeq = event.seq
      cache.lastIncrementalCheckMs = Date.now()
    } else if (event.seq > cache.upToSeq + 1) {
      cache.lastIncrementalCheckMs = 0
    }
  }

  async function ensureLatestEntry(matchId: string): Promise<SerializedBallEntry | null> {
    const cache = getReplayCache(matchId)
    const now = Date.now()
    if (cache.latestEntry && now - cache.lastLatestCheckMs < REPLAY_COALESCE_WINDOW_MS) {
      return cache.latestEntry
    }

    if (!cache.latestSyncPromise) {
      cache.latestSyncPromise = (async () => {
        try {
          const latest = await buildLatestBallEvent(ballStore, matchId)
          if (latest && (!cache.latestEntry || latest.seq > cache.latestEntry.event.seq)) {
            cache.latestEntry = { event: latest, serialized: JSON.stringify(latest) }
          }
          cache.lastLatestCheckMs = Date.now()
        } finally {
          cache.latestSyncPromise = null
        }
      })()
    }

    await cache.latestSyncPromise
    return cache.latestEntry
  }

  async function ensureReplaySlice(matchId: string, since: number): Promise<SerializedBallEntry[]> {
    const cache = getReplayCache(matchId)
    const now = Date.now()
    const needsSync =
      !cache.fullSynced ||
      since > cache.upToSeq ||
      now - cache.lastIncrementalCheckMs >= REPLAY_COALESCE_WINDOW_MS

    if (needsSync) {
      if (!cache.replaySyncPromise) {
        cache.replaySyncPromise = (async () => {
          try {
            const baselineSeq = cache.fullSynced ? cache.upToSeq : 0
            const fetched = await buildBallEventsSince(ballStore, matchId, baselineSeq)
            for (const event of fetched) {
              if (event.seq > cache.upToSeq) {
                const entry: SerializedBallEntry = { event, serialized: JSON.stringify(event) }
                cache.entries.push(entry)
                cache.upToSeq = event.seq
                if (!cache.latestEntry || event.seq >= cache.latestEntry.event.seq) {
                  cache.latestEntry = entry
                }
              }
            }

            if (cache.pendingLiveEntries.length > 0) {
              cache.pendingLiveEntries.sort((a, b) => a.event.seq - b.event.seq)
              for (const pending of cache.pendingLiveEntries) {
                if (pending.event.seq === cache.upToSeq + 1) {
                  cache.entries.push(pending)
                  cache.upToSeq = pending.event.seq
                }
              }
              cache.pendingLiveEntries = []
            }

            cache.fullSynced = true
            cache.lastIncrementalCheckMs = Date.now()
            cache.lastLatestCheckMs = cache.lastIncrementalCheckMs
          } finally {
            cache.replaySyncPromise = null
          }
        })()
      }

      await cache.replaySyncPromise
    }

    return findEntriesAfterSeq(cache.entries, since)
  }

  async function sendReplaySlice(client: WsClient, slice: SerializedBallEntry[]): Promise<boolean> {
    let sentInChunk = 0
    for (const entry of slice) {
      if (client.ws.readyState !== WebSocket.OPEN) return false
      if (entry.event.seq <= client.lastSentSeq) continue
      client.ws.send(entry.serialized)
      client.lastSentSeq = entry.event.seq
      sentInChunk += 1
      if (sentInChunk >= REPLAY_CHUNK_SIZE) {
        sentInChunk = 0
        if (client.ws.bufferedAmount > REPLAY_BACKPRESSURE_BYTES) {
          await waitForSocketBackpressure(client.ws, 15)
        } else {
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
      }
    }
    return client.ws.readyState === WebSocket.OPEN
  }

  function removeClient(client: WsClient): void {
    const group = clientsByMatch.get(client.matchId)
    if (!group) return
    group.delete(client)
    if (group.size === 0) {
      clientsByMatch.delete(client.matchId)
    }
  }

  function sendBall(client: WsClient, event: BallEvent, preSerialized?: string): boolean {
    if (client.ws.readyState !== WebSocket.OPEN) return false
    if (event.seq <= client.lastSentSeq) return false
    client.ws.send(preSerialized ?? JSON.stringify(event))
    client.lastSentSeq = event.seq
    return true
  }

  wss.on('connection', async (ws, req) => {
    const url = new URL(req.url ?? '/ws', 'http://localhost')
    const matchId = url.searchParams.get('matchId')?.trim() || DEMO_MATCH_ID
    const sinceOption = parseSinceOption(url.searchParams.get('since'))

    if (!KNOWN_MATCH_IDS.has(matchId)) {
      ws.close(1008, 'Unknown matchId')
      return
    }

    // Register client in buffering mode BEFORE awaiting DB replay so live balls
    // emitted mid-handshake are queued in order and deduplicated cleanly.
    const client: WsClient = {
      ws,
      matchId,
      state: 'buffering',
      lastSentSeq: sinceOption ?? 0,
      buffer: [],
      isAlive: true,
    }

    let group = clientsByMatch.get(matchId)
    if (!group) {
      group = new Set()
      clientsByMatch.set(matchId, group)
    }
    group.add(client)

    ws.on('pong', () => {
      client.isAlive = true
    })
    ws.on('close', () => removeClient(client))
    ws.on('error', () => removeClient(client))

    try {
      if (sinceOption === null) {
        const latest = await ensureLatestEntry(matchId)
        if (ws.readyState !== WebSocket.OPEN) {
          removeClient(client)
          return
        }
        if (latest) {
          sendBall(client, latest.event, latest.serialized)
        }
      } else {
        const missed = await ensureReplaySlice(matchId, sinceOption)
        if (ws.readyState !== WebSocket.OPEN) {
          removeClient(client)
          return
        }
        const ok = await sendReplaySlice(client, missed)
        if (!ok) {
          removeClient(client)
          return
        }
      }

      // Drain any live events buffered during the async replay or chunked sends.
      const cache = getReplayCache(matchId)
      const bySeq = new Map<number, string>()
      for (let i = Math.max(0, cache.entries.length - Math.max(client.buffer.length, 32)); i < cache.entries.length; i += 1) {
        const entry = cache.entries[i]
        bySeq.set(entry.event.seq, entry.serialized)
      }
      client.buffer.sort((a, b) => a.seq - b.seq)
      for (const event of client.buffer) {
        sendBall(client, event, bySeq.get(event.seq))
      }
      client.buffer = []
      client.state = 'live'
    } catch (error) {
      console.error('WebSocket replay failed:', error)
      removeClient(client)
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Failed to replay deliveries')
      }
    }
  })

  function sendToLiveGroup(group: Set<WsClient> | undefined, payload: string): void {
    if (!group) return
    for (const client of group) {
      if (client.ws.readyState !== WebSocket.OPEN) continue
      if (client.state === 'live') {
        client.ws.send(payload)
      }
    }
  }

  function deliverLocalBall(event: BallEvent): void {
    const startNs = process.hrtime.bigint()
    const payload = JSON.stringify(event)
    const afterSerializeNs = process.hrtime.bigint()
    const serializeMs = Number((afterSerializeNs - startNs)) / 1e6

    recordLocalBallInCache(event, payload)

    const group = clientsByMatch.get(event.matchId)
    if (!group || group.size === 0) return

    const writeOffsetsMs: number[] = []
    for (const client of group) {
      if (client.ws.readyState !== WebSocket.OPEN) continue
      if (client.state === 'buffering') {
        client.buffer.push(event)
      } else if (sendBall(client, event, payload)) {
        writeOffsetsMs.push(Number(process.hrtime.bigint() - startNs) / 1e6)
      }
    }

    if (writeOffsetsMs.length > 0) {
      writeOffsetsMs.sort((a, b) => a - b)
      const sample: WsBroadcastSample = {
        seq: event.seq,
        recipients: writeOffsetsMs.length,
        serializeMs: Number(serializeMs.toFixed(3)),
        p50SendMs: pickPercentile(writeOffsetsMs, 50),
        p95SendMs: pickPercentile(writeOffsetsMs, 95),
        maxSendMs: Number((writeOffsetsMs[writeOffsetsMs.length - 1] ?? 0).toFixed(3)),
        measuredAt: new Date().toISOString(),
      }
      recentBroadcasts.push(sample)
      if (recentBroadcasts.length > 20) {
        recentBroadcasts.shift()
      }
    }
  }

  type PubSubEnvelope =
    | { originId: string; kind: 'ball'; event: BallEvent }
    | { originId: string; kind: 'leaderboard'; matchId: string }
    | { originId: string; kind: 'chat'; matchId: string; message: ChatMessage }
    | { originId: string; kind: 'commentary'; matchId: string; commentary: CommentaryPayload }
    | { originId: string; kind: 'summary'; matchId: string; summary: InningsSummary }
    | { originId: string; kind: 'matches'; matches: MatchSummary[]; feedMeta?: ExternalFeedMeta }

  function publishCrossInstance(envelope: PubSubEnvelope): void {
    if (!pubsub) return
    void pubsub.publish(pubsubChannel, JSON.stringify(envelope)).catch((error) => {
      console.warn('PubSub publish failed:', error)
    })
  }

  if (pubsub) {
    void pubsub
      .subscribe(pubsubChannel, (raw) => {
        try {
          const msg = JSON.parse(raw) as PubSubEnvelope
          if (!msg || msg.originId === instanceId) return
          if (msg.kind === 'ball') deliverLocalBall(msg.event)
          else if (msg.kind === 'leaderboard') {
            sendToLiveGroup(clientsByMatch.get(msg.matchId), JSON.stringify({ type: 'leaderboard', matchId: msg.matchId }))
          } else if (msg.kind === 'chat') {
            sendToLiveGroup(clientsByMatch.get(msg.matchId), JSON.stringify({ type: 'chat', matchId: msg.matchId, message: msg.message }))
          } else if (msg.kind === 'commentary') {
            sendToLiveGroup(
              clientsByMatch.get(msg.matchId),
              JSON.stringify({ type: 'commentary', matchId: msg.matchId, ...msg.commentary }),
            )
          } else if (msg.kind === 'summary') {
            sendToLiveGroup(
              clientsByMatch.get(msg.matchId),
              JSON.stringify({ type: 'summary', matchId: msg.matchId, summary: msg.summary }),
            )
          } else if (msg.kind === 'matches') {
            const payload = JSON.stringify({
              type: 'matches',
              matches: msg.matches,
              ...(msg.feedMeta ? { feedMeta: msg.feedMeta } : {}),
            })
            for (const group of clientsByMatch.values()) {
              sendToLiveGroup(group, payload)
            }
          }
        } catch {
          /* Ignore malformed pub/sub payloads. */
        }
      })
      .then((unsub) => {
        unsubscribePubSub = unsub
      })
      .catch((error) => {
        console.warn('PubSub subscription failed:', error)
      })
  }

  const heartbeatTimer = setInterval(() => {
    for (const group of clientsByMatch.values()) {
      for (const client of Array.from(group)) {
        if (!client.isAlive) {
          removeClient(client)
          client.ws.terminate()
          continue
        }
        client.isAlive = false
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping()
        }
      }
    }
  }, heartbeatIntervalMs)
  heartbeatTimer.unref?.()

  return {
    broadcast(event: BallEvent): void {
      deliverLocalBall(event)
      publishCrossInstance({ originId: instanceId, kind: 'ball', event })
    },

    broadcastLeaderboard(matchId: string): void {
      sendToLiveGroup(clientsByMatch.get(matchId), JSON.stringify({ type: 'leaderboard', matchId }))
      publishCrossInstance({ originId: instanceId, kind: 'leaderboard', matchId })
    },

    broadcastChat(matchId: string, message: ChatMessage): void {
      sendToLiveGroup(clientsByMatch.get(matchId), JSON.stringify({ type: 'chat', matchId, message }))
      publishCrossInstance({ originId: instanceId, kind: 'chat', matchId, message })
    },

    broadcastCommentary(matchId: string, commentary: CommentaryPayload): void {
      sendToLiveGroup(clientsByMatch.get(matchId), JSON.stringify({ type: 'commentary', matchId, ...commentary }))
      publishCrossInstance({ originId: instanceId, kind: 'commentary', matchId, commentary })
    },

    broadcastSummary(matchId: string, summary: InningsSummary): void {
      sendToLiveGroup(clientsByMatch.get(matchId), JSON.stringify({ type: 'summary', matchId, summary }))
      publishCrossInstance({ originId: instanceId, kind: 'summary', matchId, summary })
    },

    broadcastMatches(matches: MatchSummary[], feedMeta?: ExternalFeedMeta): void {
      const payload = JSON.stringify({ type: 'matches', matches, ...(feedMeta ? { feedMeta } : {}) })
      for (const group of clientsByMatch.values()) {
        sendToLiveGroup(group, payload)
      }
      publishCrossInstance({ originId: instanceId, kind: 'matches', matches, feedMeta })
    },

    pruneReplayCacheBeforeCycle(matchId: string, minCycleToKeep: number): void {
      if (minCycleToKeep <= 1) return
      const cache = replayCaches.get(matchId)
      if (!cache || cache.entries.length === 0) return
      if (cache.entries[0].event.cycle >= minCycleToKeep) return
      cache.entries = cache.entries.filter((entry) => entry.event.cycle >= minCycleToKeep)
    },

    getFanoutMetrics(): WsFanoutMetrics {
      return {
        lastBroadcast: recentBroadcasts.at(-1) ?? null,
        recentBroadcasts: [...recentBroadcasts],
      }
    },

    async close(): Promise<void> {
      clearInterval(heartbeatTimer)
      await unsubscribePubSub?.()
      for (const group of clientsByMatch.values()) {
        for (const client of group) {
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.close(1001, 'Server shutting down')
          } else {
            client.ws.terminate()
          }
        }
      }
      clientsByMatch.clear()
      return new Promise((resolve) => {
        wss.close(() => resolve())
      })
    },

    clientCount(matchId?: string): number {
      if (matchId) return clientsByMatch.get(matchId)?.size ?? 0
      let total = 0
      for (const group of clientsByMatch.values()) {
        total += group.size
      }
      return total
    },
  }
}
