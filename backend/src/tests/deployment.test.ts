import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, describe, it } from 'node:test'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { createInMemoryChatStore } from '../matches/chatStore.js'
import { createChatModerator } from '../matches/moderation.js'
import { createInMemoryPredictionStore } from '../matches/predictionStore.js'
import { DEMO_MATCH_ID, DEMO_SCRIPT } from '../matches/script.js'
import { createMatchSimulator } from '../matches/simulator.js'
import { createInMemoryBallStore } from '../matches/store.js'
import { parseAllowedOrigins } from '../origins.js'
import { AppError, type AuthService, type AuthUser, type BallEvent, type LoginInput, type SignupInput } from '../types.js'
import { attachWebSocketServer, type WebSocketHub } from '../ws.js'

function createAuthService(): { service: AuthService; fanToken: string } {
  const usersByEmail = new Map<string, { user: AuthUser; password: string }>()
  const usersByToken = new Map<string, AuthUser>()
  let nextId = 1

  const seed = (email: string, password: string, name: string, role: 'fan' | 'admin') => {
    const user: AuthUser = { id: `split-u-${nextId++}`, email, name, role }
    const token = `tok-${user.id}`
    usersByEmail.set(email, { user, password })
    usersByToken.set(token, user)
    return { user, token }
  }

  const seeded = seed('split-fan@example.com', 'Cricket#2026', 'Split Fan', 'fan')

  const service: AuthService = {
    async signup(input: SignupInput) {
      if (usersByEmail.has(input.email)) throw new AppError(409, 'Duplicate email.')
      const created = seed(input.email, input.password, input.name, 'fan')
      return { token: created.token, user: created.user }
    },
    async login(input: LoginInput) {
      const rec = usersByEmail.get(input.email)
      if (!rec || rec.password !== input.password) throw new AppError(401, 'Invalid credentials.')
      return { token: `tok-${rec.user.id}`, user: rec.user }
    },
    async verifyToken(token: string) {
      return usersByToken.get(token) ?? null
    },
  }

  return { service, fanToken: seeded.token }
}

describe('Split deployment CORS, origin checks, WebSocket ping/pong, and single-service fallback', () => {
  let frontendServer: http.Server | undefined
  let frontendOrigin: string
  let backendServer: http.Server | undefined
  let backendHttpUrl: string
  let backendWsUrl: string
  let wsHub: WebSocketHub | undefined
  let ballStore: ReturnType<typeof createInMemoryBallStore>
  let simulator: ReturnType<typeof createMatchSimulator> | undefined
  const secondAllowedOrigin = 'https://krikbuzz-preview.vercel.app'
  const disallowedOrigin = 'https://evil-attacker.example.com'

  before(async () => {
    frontendServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<!doctype html><html><body>Vercel Origin</body></html>')
    })
    await new Promise<void>((resolve) => frontendServer!.listen(0, '127.0.0.1', resolve))
    const feAddr = frontendServer.address()
    if (!feAddr || typeof feAddr === 'string') throw new Error('Frontend test server failed to bind')
    frontendOrigin = `http://127.0.0.1:${feAddr.port}`

    const { service } = createAuthService()
    ballStore = createInMemoryBallStore()
    const predictionStore = createInMemoryPredictionStore()
    const chatStore = createInMemoryChatStore()
    const chatModerator = createChatModerator({ timeoutMs: 200 })

    simulator = createMatchSimulator({
      ballStore,
      matchId: DEMO_MATCH_ID,
      intervalMs: 60_000,
      deferCommentary: true,
      onBall(event) {
        wsHub?.broadcast(event)
      },
    })
    await simulator.init()
    await simulator.step()
    await simulator.step()

    const allowedOrigins = parseAllowedOrigins(`${frontendOrigin}, ${secondAllowedOrigin}/`)

    const app = createApp({
      authService: service,
      ballStore,
      predictionStore,
      chatStore,
      chatModerator,
      simulator,
      allowedOrigins,
      onChatMessage(matchId, msg) {
        wsHub?.broadcastChat(matchId, msg)
      },
    })

    backendServer = http.createServer(app)
    wsHub = attachWebSocketServer(backendServer, ballStore, {
      allowedOrigins,
      heartbeatIntervalMs: 40,
    })

    await new Promise<void>((resolve) => backendServer!.listen(0, '127.0.0.1', resolve))
    const beAddr = backendServer.address()
    if (!beAddr || typeof beAddr === 'string') throw new Error('Backend test server failed to bind')
    backendHttpUrl = `http://127.0.0.1:${beAddr.port}`
    backendWsUrl = `ws://127.0.0.1:${beAddr.port}/ws`
  })

  after(async () => {
    simulator?.stop()
    await wsHub?.close()
    backendServer?.closeAllConnections?.()
    frontendServer?.closeAllConnections?.()
    if (backendServer?.listening) {
      await new Promise<void>((resolve) => backendServer!.close(() => resolve()))
    }
    if (frontendServer?.listening) {
      await new Promise<void>((resolve) => frontendServer!.close(() => resolve()))
    }
  })

  it('rejects "*" and malformed origins in parseAllowedOrigins', () => {
    assert.throws(() => parseAllowedOrigins('*'), /Wildcard/)
    assert.throws(() => parseAllowedOrigins('not-a-url'), /Invalid origin/)
    assert.deepEqual(
      parseAllowedOrigins(' https://a.vercel.app/ , https://b.vercel.app/path , https://a.vercel.app '),
      ['https://a.vercel.app', 'https://b.vercel.app'],
    )
  })

  it('supports login, REST calls, predictions, chat, WebSocket, and reconnect across two separate origins without "*" CORS', async () => {
    // 1. OPTIONS preflight with Authorization and Content-Type
    const preflight = await fetch(`${backendHttpUrl}/api/matches/demo/chat`, {
      method: 'OPTIONS',
      headers: {
        Origin: frontendOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Authorization, Content-Type',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), frontendOrigin)
    assert.notEqual(preflight.headers.get('access-control-allow-origin'), '*')
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Authorization/i)
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Content-Type/i)

    // 2. Second comma-separated origin also works cleanly
    const healthRes = await fetch(`${backendHttpUrl}/api/health`, {
      headers: { Origin: secondAllowedOrigin },
    })
    assert.equal(healthRes.status, 200)
    assert.equal(healthRes.headers.get('access-control-allow-origin'), secondAllowedOrigin)

    // 3. Cross-origin login
    const loginRes = await fetch(`${backendHttpUrl}/api/auth/login`, {
      method: 'POST',
      headers: { Origin: frontendOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'split-fan@example.com', password: 'Cricket#2026' }),
    })
    assert.equal(loginRes.status, 200)
    assert.equal(loginRes.headers.get('access-control-allow-origin'), frontendOrigin)
    const loginJson = (await loginRes.json()) as { token: string; user: AuthUser }
    assert.ok(loginJson.token)

    // 4. Cross-origin REST matches + leaderboard
    const matchesRes = await fetch(`${backendHttpUrl}/api/matches`, {
      headers: { Origin: frontendOrigin },
    })
    assert.equal(matchesRes.status, 200)
    assert.equal(matchesRes.headers.get('access-control-allow-origin'), frontendOrigin)

    const lbRes = await fetch(`${backendHttpUrl}/api/matches/demo/leaderboard`, {
      headers: { Origin: frontendOrigin, Authorization: `Bearer ${loginJson.token}` },
    })
    assert.equal(lbRes.status, 200)
    const lbJson = (await lbRes.json()) as { openWindow: { innings: number; over: number } }

    // 5. Cross-origin prediction submission
    const predRes = await fetch(`${backendHttpUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: {
        Origin: frontendOrigin,
        Authorization: `Bearer ${loginJson.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        innings: lbJson.openWindow.innings,
        over: lbJson.openWindow.over,
        bucket: '6-10',
      }),
    })
    assert.equal(predRes.status, 201)
    assert.equal(predRes.headers.get('access-control-allow-origin'), frontendOrigin)

    // 6. Cross-origin WebSocket with live balls, chat broadcast, and ?since reconnect
    const firstEvents: BallEvent[] = []
    let chatReceived = false
    const ws1 = new WebSocket(`${backendWsUrl}?matchId=demo&since=0`, {
      headers: { Origin: frontendOrigin },
    })

    let resolveBalls!: () => void
    const ballsReady = new Promise<void>((resolve, reject) => {
      resolveBalls = resolve
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for initial balls; got ${firstEvents.length}`)), 3000)
      timer.unref?.()
    })
    let resolveChat!: () => void
    const chatDone = new Promise<void>((resolve, reject) => {
      resolveChat = resolve
      const timer = setTimeout(() => reject(new Error('Timed out waiting for chat WS broadcast')), 3000)
      timer.unref?.()
    })

    ws1.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as { type?: string; seq?: number; message?: { text?: string } }
      if (msg.type === 'ball') {
        firstEvents.push(msg as BallEvent)
        if (firstEvents.length >= 2) resolveBalls()
      } else if (msg.type === 'chat' && msg.message?.text === 'Cross-origin six!') {
        chatReceived = true
        resolveChat()
      }
    })

    await new Promise<void>((resolve, reject) => {
      ws1.once('open', resolve)
      ws1.once('error', reject)
    })

    await ballsReady
    assert.deepEqual(
      firstEvents.map((e) => e.seq),
      [1, 2],
    )

    // 7. Cross-origin chat post triggers WebSocket delivery
    const chatRes = await fetch(`${backendHttpUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        Origin: frontendOrigin,
        Authorization: `Bearer ${loginJson.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: 'Cross-origin six!' }),
    })
    assert.equal(chatRes.status, 201)
    await chatDone
    assert.equal(chatReceived, true)
    ws1.close()

    // Step another delivery while disconnected, then reconnect with since=2
    const step3 = await simulator!.step()
    assert.equal(step3?.seq, 3)

    const ws2 = new WebSocket(`${backendWsUrl}?matchId=demo&since=2`, {
      headers: { Origin: frontendOrigin },
    })
    const replayed: number[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for replay ball; got ${replayed.length}`)), 3000)
      timer.unref?.()
      ws2.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      ws2.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type?: string; seq?: number }
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          replayed.push(msg.seq)
          clearTimeout(timer)
          resolve()
        }
      })
    })
    assert.deepEqual(replayed, [3])
    ws2.close()
  })

  it('blocks requests and WebSocket handshakes from non-allowed origins', async () => {
    const preflight = await fetch(`${backendHttpUrl}/api/matches/demo/chat`, {
      method: 'OPTIONS',
      headers: {
        Origin: disallowedOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Authorization, Content-Type',
      },
    })
    assert.equal(preflight.status, 403)
    assert.equal(preflight.headers.get('access-control-allow-origin'), null)

    const restRes = await fetch(`${backendHttpUrl}/api/matches`, {
      headers: { Origin: disallowedOrigin },
    })
    assert.equal(restRes.status, 403)
    assert.equal(restRes.headers.get('access-control-allow-origin'), null)

    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`${backendWsUrl}?matchId=demo&since=0`, {
            headers: { Origin: disallowedOrigin },
          })
          ws.once('open', () => {
            ws.close()
            resolve()
          })
          ws.once('error', reject)
          ws.once('unexpected-response', (_req, res) => {
            reject(new Error(`HTTP ${res.statusCode}`))
          })
        }),
      /403/,
    )
  })

  it('keeps responsive ping/pong WebSocket clients open and terminates unresponsive dead sockets', async () => {
    const beforeCount = wsHub!.clientCount(DEMO_MATCH_ID)

    // Healthy client automatically replies with PONG to server PINGs
    const healthy = new WebSocket(`${backendWsUrl}?matchId=demo&since=999`, {
      headers: { Origin: frontendOrigin },
    })
    let pingFrames = 0
    healthy.on('ping', () => {
      pingFrames += 1
    })
    await new Promise<void>((resolve) => healthy.once('open', resolve))

    // Simulated dead client suppresses autoPong so it never responds to server PINGs
    const silentDead = new WebSocket(`${backendWsUrl}?matchId=demo&since=999`, {
      headers: { Origin: frontendOrigin },
      autoPong: false,
    } as WebSocket.ClientOptions)
    let deadClosed = false
    silentDead.once('close', () => {
      deadClosed = true
    })
    await new Promise<void>((resolve) => silentDead.once('open', resolve))

    // Wait for heartbeats until unresponsive socket closes (up to 1500ms for cold-CPU resilience)
    const deadline = Date.now() + 1500
    while ((!deadClosed || pingFrames < 2) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25))
    }

    assert.equal(deadClosed, true)
    assert.equal(healthy.readyState, WebSocket.OPEN)
    assert.ok(pingFrames >= 2, `Expected >=2 server ping frames, got ${pingFrames}`)
    assert.equal(wsHub!.clientCount(DEMO_MATCH_ID), beforeCount + 1)

    healthy.close()
    await new Promise((r) => setTimeout(r, 30))
  })

  it('preserves single-service same-origin mode when FRONTEND_ORIGIN is empty', async () => {
    const { service } = createAuthService()
    const singleStore = createInMemoryBallStore()
    await singleStore.insertBall({ ...DEMO_SCRIPT[0], matchId: DEMO_MATCH_ID, cycle: 1 })
    const singleApp = createApp({ authService: service, ballStore: singleStore, allowedOrigins: [] })
    const singleServer = http.createServer(singleApp)
    const singleHub = attachWebSocketServer(singleServer, singleStore, { allowedOrigins: [] })

    await new Promise<void>((resolve) => singleServer.listen(0, '127.0.0.1', resolve))
    const addr = singleServer.address()
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind single-service server')
    const sameOrigin = `http://127.0.0.1:${addr.port}`

    try {
      const okRes = await fetch(`${sameOrigin}/api/matches`, {
        headers: { Origin: sameOrigin },
      })
      assert.equal(okRes.status, 200)
      assert.equal(okRes.headers.get('access-control-allow-origin'), sameOrigin)

      const blockedRes = await fetch(`${sameOrigin}/api/matches`, {
        headers: { Origin: disallowedOrigin },
      })
      assert.equal(blockedRes.status, 403)
    } finally {
      await singleHub.close()
      singleServer.closeAllConnections?.()
      await new Promise<void>((resolve) => singleServer.close(() => resolve()))
    }
  })
})
