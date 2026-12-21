import type { Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { buildBallEventsSince } from './matches/events.js'
import { KNOWN_MATCH_IDS } from './matches/scoreboard.js'
import { DEMO_MATCH_ID } from './matches/script.js'
import type { CommentaryPayload } from './matches/commentary.js'
import type { BallEvent, BallStore, ChatMessage } from './types.js'

interface WsClient {
  ws: WebSocket
  matchId: string
  state: 'buffering' | 'live'
  lastSentSeq: number
  buffer: BallEvent[]
}

export interface WebSocketHub {
  broadcast(event: BallEvent): void
  broadcastLeaderboard(matchId: string): void
  broadcastChat(matchId: string, message: ChatMessage): void
  broadcastCommentary(matchId: string, commentary: CommentaryPayload): void
  close(): Promise<void>
  clientCount(matchId?: string): number
}

export function parseSinceParam(raw: string | null): number {
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

export function attachWebSocketServer(server: Server, ballStore: BallStore): WebSocketHub {
  const wss = new WebSocketServer({ server, path: '/ws' })
  const clientsByMatch = new Map<string, Set<WsClient>>()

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
    }

    let group = clientsByMatch.get(matchId)
    if (!group) {
      group = new Set()
      clientsByMatch.set(matchId, group)
    }
    group.add(client)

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

  return {
    broadcast(event: BallEvent): void {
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
    },

    broadcastLeaderboard(matchId: string): void {
      const group = clientsByMatch.get(matchId)
      if (!group) return
      const payload = JSON.stringify({ type: 'leaderboard', matchId })
      for (const client of group) {
        if (client.ws.readyState !== WebSocket.OPEN) continue
        if (client.state === 'live') {
          client.ws.send(payload)
        }
      }
    },

    broadcastChat(matchId: string, message: ChatMessage): void {
      const group = clientsByMatch.get(matchId)
      if (!group) return
      const payload = JSON.stringify({ type: 'chat', matchId, message })
      for (const client of group) {
        if (client.ws.readyState !== WebSocket.OPEN) continue
        if (client.state === 'live') {
          client.ws.send(payload)
        }
      }
    },

    broadcastCommentary(matchId: string, commentary: CommentaryPayload): void {
      const group = clientsByMatch.get(matchId)
      if (!group) return
      const payload = JSON.stringify({ type: 'commentary', matchId, ...commentary })
      for (const client of group) {
        if (client.ws.readyState !== WebSocket.OPEN) continue
        if (client.state === 'live') {
          client.ws.send(payload)
        }
      }
    },

    close(): Promise<void> {
      for (const group of clientsByMatch.values()) {
        for (const client of group) {
          client.ws.terminate()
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
