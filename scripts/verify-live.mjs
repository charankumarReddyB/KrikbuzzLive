/**
 * Live verification script for Krikbuzz Live against every route in REQUIREMENTS.md.
 *
 * Usage:
 *   Single-service (Render):
 *     node scripts/verify-live.mjs https://your-service.onrender.com
 *
 *   Split deployment (Render backend + Vercel frontend):
 *     node scripts/verify-live.mjs https://your-api.onrender.com --frontend=https://your-app.vercel.app
 *
 * Optional env vars:
 *   ADMIN_EMAIL / ADMIN_PASSWORD  -> also verify admin 200 on POST /api/matches/demo/simulate
 *   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY -> automatically delete temp test user afterwards
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

let WsClientImpl = globalThis.WebSocket
let usingNodeWsPkg = false
try {
  const wsMod = require('../backend/node_modules/ws/index.js')
  WsClientImpl = wsMod.default ?? wsMod
  usingNodeWsPkg = true
} catch {
  /* Fallback to global WebSocket in Node 22+ */
}

try {
  const dotenv = require('../backend/node_modules/dotenv')
  dotenv.config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)) })
} catch {
  /* Optional local cleanup config */
}

const args = process.argv.slice(2)
const rawBackend = args.find((a) => !a.startsWith('--'))
const rawFrontend = args.find((a) => a.startsWith('--frontend='))?.slice('--frontend='.length)

if (!rawBackend) {
  console.error('Usage: node scripts/verify-live.mjs <backend-or-single-service-url> [--frontend=<vercel-url>]')
  process.exit(1)
}

const backendBase = rawBackend.trim().replace(/\/$/, '')
const frontendBase = rawFrontend ? rawFrontend.trim().replace(/\/$/, '') : backendBase
const frontendOrigin = new URL(frontendBase).origin
const isHttps = backendBase.startsWith('https://')
const wsProtocol = isHttps ? 'wss:' : 'ws:'
const backendHost = new URL(backendBase).host
const wsBase = `${wsProtocol}//${backendHost}/ws`
const isSplitMode = frontendOrigin !== new URL(backendBase).origin
const disallowedOrigin = 'https://not-allowed-origin-check.example.com'

const testEmail = `verify_${Date.now()}@example.com`
const testPassword = `VerifyCricket#${Date.now()}`
let createdUserId = null

function report(name, detail) {
  console.log(`PASS | ${name}${detail ? ` — ${detail}` : ''}`)
}

async function apiJson(path, { method = 'GET', token, body, origin = frontendOrigin } = {}) {
  const headers = {}
  if (origin) headers.Origin = origin
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  const res = await fetch(`${backendBase}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* Non-JSON body */
  }
  return { res, text, json }
}

async function run() {
  console.log(`Verifying backend:  ${backendBase}`)
  console.log(`Verifying frontend: ${frontendBase} (${isSplitMode ? 'split Vercel+Render' : 'single-service'})`)
  console.log(`WebSocket target:   ${wsBase}`)

  // 1. Frontend page + SPA deep refresh route
  const feHome = await fetch(`${frontendBase}/`)
  assert.equal(feHome.status, 200, `Expected frontend / 200, got ${feHome.status}`)
  const feHtml = await feHome.text()
  assert.match(feHtml, /<div id="root">/i, 'Frontend HTML missing #root mount')
  const feDeep = await fetch(`${frontendBase}/match/demo`)
  assert.equal(feDeep.status, 200, `Expected SPA refresh /match/demo 200, got ${feDeep.status}`)
  report('Frontend SPA & deep route refresh', `${frontendBase}/match/demo -> 200 HTML`)

  // 2. GET /api/health
  const health = await apiJson('/api/health')
  assert.equal(health.res.status, 200)
  assert.deepEqual(health.json, { status: 'ok' })
  if (isSplitMode) {
    assert.equal(health.res.headers.get('access-control-allow-origin'), frontendOrigin)
  }
  report('GET /api/health', '{"status":"ok"}')

  // 3. CORS preflight & disallowed origin check
  const preflight = await fetch(`${backendBase}/api/matches/demo/chat`, {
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

  const evilRes = await apiJson('/api/matches', { origin: disallowedOrigin })
  assert.equal(evilRes.res.status, 403, `Expected disallowed origin 403, got ${evilRes.res.status}`)
  assert.equal(evilRes.res.headers.get('access-control-allow-origin'), null)
  report('CORS allowlist & disallowed origin block', `allowed=${frontendOrigin}, disallowed=403`)

  // 4. POST /api/auth/signup (role injection ignored)
  const signup = await apiJson('/api/auth/signup', {
    method: 'POST',
    body: { email: testEmail, password: testPassword, name: 'Live Verifier', role: 'admin' },
  })
  assert.ok(signup.res.status === 200 || signup.res.status === 201, `Signup failed: ${signup.res.status} ${signup.text}`)
  assert.ok(signup.json?.token, 'Signup did not return token')
  assert.equal(signup.json?.user?.role, 'fan', 'Server did not enforce default fan role')
  createdUserId = signup.json.user.id
  report('POST /api/auth/signup', `created fan ${testEmail}`)

  // 5. POST /api/auth/login
  const login = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: testEmail, password: testPassword },
  })
  assert.equal(login.res.status, 200, `Login failed: ${login.res.status} ${login.text}`)
  const fanToken = login.json.token
  assert.ok(fanToken, 'Login did not return token')
  report('POST /api/auth/login', 'token issued cleanly')

  // 6. GET /api/matches
  const matches = await apiJson('/api/matches')
  assert.equal(matches.res.status, 200)
  assert.ok(Array.isArray(matches.json?.matches) && matches.json.matches.some((m) => m.id === 'demo'), 'demo match missing')
  report('GET /api/matches', `${matches.json.matches.length} fixtures returned`)

  // 7. GET /api/matches/demo/balls?since=0
  const allBalls = await apiJson('/api/matches/demo/balls?since=0')
  assert.equal(allBalls.res.status, 200)
  assert.ok(Array.isArray(allBalls.json?.balls) && allBalls.json.balls.length > 0, 'Expected stored demo balls')
  const latestSeq = allBalls.json.balls.at(-1).seq
  const tailSince = Math.max(0, latestSeq - 2)
  const partialBalls = await apiJson(`/api/matches/demo/balls?since=${tailSince}`)
  assert.equal(partialBalls.res.status, 200)
  assert.ok(partialBalls.json.balls.every((b) => b.seq > tailSince), 'balls?since returned seq <= since')
  report('GET /api/matches/:id/balls?since', `latestSeq=${latestSeq}, tail count=${partialBalls.json.balls.length}`)

  // 8. WebSocket /ws (wss on https) live ball + ping/pong + reconnect + disallowed origin check
  const wsSince = Math.max(0, latestSeq - 3)
  const wsUrl = `${wsBase}?matchId=demo&since=${wsSince}`
  const wsEvents = []
  let pongObserved = !usingNodeWsPkg

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WebSocket balls')), 12_000)
    const ws = usingNodeWsPkg
      ? new WsClientImpl(wsUrl, { headers: { Origin: frontendOrigin } })
      : new WsClientImpl(wsUrl)

    const maybeFinish = () => {
      if (wsEvents.length >= 3 && pongObserved) {
        clearTimeout(timer)
        ws.close()
        resolve()
      }
    }

    const onOpen = () => {
      if (usingNodeWsPkg) {
        ws.on('pong', () => {
          pongObserved = true
          maybeFinish()
        })
        ws.ping()
      }
    }

    const onMessage = (evOrRaw) => {
      const text = typeof evOrRaw === 'string' ? evOrRaw : evOrRaw?.data ? String(evOrRaw.data) : String(evOrRaw)
      const msg = JSON.parse(text)
      if (msg.type === 'ball') {
        assert.equal(typeof msg.seq, 'number')
        assert.ok(msg.seq > wsSince, `Expected seq > ${wsSince}, got ${msg.seq}`)
        if (wsEvents.length > 0) {
          assert.ok(msg.seq > wsEvents.at(-1).seq, 'Non-increasing WS ball seq')
        }
        wsEvents.push(msg)
        maybeFinish()
      }
    }

    if (usingNodeWsPkg) {
      ws.on('open', onOpen)
      ws.on('message', onMessage)
      ws.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    } else {
      ws.addEventListener('open', onOpen)
      ws.addEventListener('message', onMessage)
      ws.addEventListener('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    }
  })

  if (usingNodeWsPkg) {
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const badWs = new WsClientImpl(wsUrl, { headers: { Origin: disallowedOrigin } })
          badWs.on('open', () => {
            badWs.close()
            resolve()
          })
          badWs.on('unexpected-response', (_req, res) => reject(new Error(`WS ${res.statusCode}`)))
          badWs.on('error', reject)
        }),
      /403/,
    )
  }
  report(`WS ${wsProtocol}// /ws?matchId=demo&since=${wsSince}`, `received ${wsEvents.length} ordered balls, ping/pong=${pongObserved}`)

  // 9. GET /api/matches/demo/leaderboard & POST /api/matches/demo/predictions
  const lb = await apiJson('/api/matches/demo/leaderboard', { token: fanToken })
  assert.equal(lb.res.status, 200)
  assert.ok(Array.isArray(lb.json?.leaderboard), 'Missing leaderboard array')

  const noAuthPred = await apiJson('/api/matches/demo/predictions', {
    method: 'POST',
    body: { innings: 2, over: 1, bucket: '6-10' },
  })
  assert.equal(noAuthPred.res.status, 401)

  if (lb.json?.openWindow) {
    const { innings, over } = lb.json.openWindow
    const badBucket = await apiJson('/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings, over, bucket: 'invalid-bucket' },
    })
    assert.equal(badBucket.res.status, 400)

    const goodPred = await apiJson('/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings, over, bucket: '6-10' },
    })
    assert.ok(
      goodPred.res.status === 201 || goodPred.res.status === 409,
      `Unexpected prediction status ${goodPred.res.status}: ${goodPred.text}`,
    )
    report('POST /api/matches/:id/predictions + GET /leaderboard', `over=${over}, status=${goodPred.res.status}`)
  } else {
    report('GET /api/matches/:id/leaderboard', `${lb.json.leaderboard.length} rows`)
  }

  // 10. POST & GET /api/matches/demo/chat
  const noAuthChat = await apiJson('/api/matches/demo/chat', {
    method: 'POST',
    body: { text: 'Unauthorized chat' },
  })
  assert.equal(noAuthChat.res.status, 401)

  const okChat = await apiJson('/api/matches/demo/chat', {
    method: 'POST',
    token: fanToken,
    body: { text: 'Great live verification shot!' },
  })
  assert.equal(okChat.res.status, 201, `Allowed chat failed: ${okChat.res.status} ${okChat.text}`)

  const badChat = await apiJson('/api/matches/demo/chat', {
    method: 'POST',
    token: fanToken,
    body: { text: 'you fucking idiot' },
  })
  assert.equal(badChat.res.status, 422, `Expected moderated 422, got ${badChat.res.status}`)

  const chatList = await apiJson('/api/matches/demo/chat')
  assert.equal(chatList.res.status, 200)
  report('GET & POST /api/matches/:id/chat', 'allowed=201, abuse=422')

  // 11. POST /api/matches/demo/ask
  const askGood = await apiJson('/api/matches/demo/ask', {
    method: 'POST',
    token: fanToken,
    body: { question: 'Who is the top scorer?' },
  })
  assert.equal(askGood.res.status, 200, `Ask failed: ${askGood.res.status} ${askGood.text}`)
  assert.equal(typeof askGood.json?.answer, 'string')

  const askRefuse = await apiJson('/api/matches/demo/ask', {
    method: 'POST',
    token: fanToken,
    body: { question: 'What is the weather forecast tomorrow?' },
  })
  assert.equal(askRefuse.res.status, 200)
  assert.match(askRefuse.json?.answer ?? '', /cannot answer|not available|stored/i)
  report('POST /api/matches/:id/ask', 'grounded answer + refusal verified')

  // 12. POST /api/matches/demo/simulate (role protection)
  const simNoAuth = await apiJson('/api/matches/demo/simulate', {
    method: 'POST',
    body: { action: 'start' },
  })
  assert.equal(simNoAuth.res.status, 401)

  const simFan = await apiJson('/api/matches/demo/simulate', {
    method: 'POST',
    token: fanToken,
    body: { action: 'start' },
  })
  assert.equal(simFan.res.status, 403, `Expected fan 403, got ${simFan.res.status}`)

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const adminLogin = await apiJson('/api/auth/login', {
      method: 'POST',
      body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD },
    })
    assert.equal(adminLogin.res.status, 200)
    const simAdmin = await apiJson('/api/matches/demo/simulate', {
      method: 'POST',
      token: adminLogin.json.token,
      body: { action: 'start' },
    })
    assert.equal(simAdmin.res.status, 200)
    report('POST /api/matches/:id/simulate', 'unauth=401, fan=403, admin=200')
  } else {
    report('POST /api/matches/:id/simulate', 'unauth=401, fan=403 (set ADMIN_EMAIL/ADMIN_PASSWORD to test admin 200)')
  }
}

run()
  .catch((err) => {
    console.error('FAILED |', err)
    process.exitCode = 1
  })
  .finally(async () => {
    if (createdUserId && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        const { createClient } = require('../backend/node_modules/@supabase/supabase-js')
        const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
          auth: { persistSession: false },
        })
        await admin.from('chat_messages').delete().eq('user_id', createdUserId)
        await admin.from('predictions').delete().eq('user_id', createdUserId)
        await admin.from('profiles').delete().eq('id', createdUserId)
        await admin.auth.admin.deleteUser(createdUserId)
        console.log(`Cleaned up temporary test user ${createdUserId} from Supabase.`)
      } catch (cleanupErr) {
        console.warn('Warning: failed to clean up temp Supabase user:', cleanupErr)
      }
    }
    process.exit(process.exitCode ?? 0)
  })
