import crypto from 'node:crypto'
import type { Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { buildBallEventsSince } from './matches/events.js'
import type { PubSubBus } from './matches/pubsub.js'
import { KNOWN_MATCH_IDS } from './matches/scoreboard.js'
import { DEMO_MATCH_ID } from './matches/script.js'
import type { CommentaryPayload } from './matches/commentary.js'
import { validateRequestOrigin } from './origins.js'
import type { BallEvent, BallStore, ChatMessage, ExternalFeedMeta, InningsSummary, MatchSummary } from './types.js'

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
  close(): Promise<void>
  clientCount(matchId?: string): number
}

export function parseSinceParam(raw: string | null): number {
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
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
  const instanceId = crypto.randomUUID()
  const pubsub = options.pubsub
  const pubsubChannel = `${options.channelPrefix ?? 'krikbuzz'}:ws`
  let unsubscribePubSub: (() => Promise<void>) | null = null

  function removeClient(client: WsClient): void {
    const group = clientsByMatch.get(client.matchId)
    if (!group) return
    group.delete(client)
    if (group.size === 0) {
      clientsByMatch.delete(client.matchId)
    }
  }

  function sendBall(client: WsClient, event: BallEvent): void {
    if (client.ws.readyState !== WebSocket.OPEN) return
    if (event.seq <= client.lastSentSeq) return
    client.ws.send(JSON.stringify(event))
    client.lastSentSeq = event.seq
  }

  wss.on('connection', async (ws, req) => {
    const url = new URL(req.url ?? '/ws', 'http://localhost')
    const matchId = url.searchParams.get('matchId')?.trim() || DEMO_MATCH_ID
    const since = parseSinceParam(url.searchParams.get('since'))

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
      lastSentSeq: since,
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
      const missed = await buildBallEventsSince(ballStore, matchId, since)
      if (ws.readyState !== WebSocket.OPEN) {
        removeClient(client)
        return
      }

      for (const event of missed) {
        sendBall(client, event)
      }

      // Drain any live events buffered during the async replay query.
      client.buffer.sort((a, b) => a.seq - b.seq)
      for (const event of client.buffer) {
        sendBall(client, event)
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
    const group = clientsByMatch.get(event.matchId)
    if (!group) return
    for (const client of group) {
      if (client.ws.readyState !== WebSocket.OPEN) continue
      if (client.state === 'buffering') {
        client.buffer.push(event)
      } else {
        sendBall(client, event)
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
