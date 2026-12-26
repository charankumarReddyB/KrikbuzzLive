import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import request from 'supertest'
import { createApp } from '../app.js'
import { parseEmailList, warnIfTooManyAdminEmails } from '../config.js'
import { createUserRateLimiter } from '../matches/rateLimit.js'
import { createInMemoryPredictionStore } from '../matches/predictionStore.js'
import { createOverScorer } from '../matches/scorer.js'
import { DEMO_MATCH_ID, DEMO_SCRIPT } from '../matches/script.js'
import { createMatchSimulator } from '../matches/simulator.js'
import { createInMemoryBallStore } from '../matches/store.js'
import { createRequireAuth, requireRole } from '../middleware/auth.js'
import { createSupabaseAuthService } from '../supabase.js'
import { AppError, type AuthService, type AuthUser, type BallEvent, type LoginInput, type SignupInput } from '../types.js'
import { attachWebSocketServer } from '../ws.js'

function createFakeAuthService() {
  const usersByEmail = new Map<string, { user: AuthUser; password: string }>()
  const usersByToken = new Map<string, AuthUser>()
  const signupCalls: SignupInput[] = []
  let nextId = 1

  const seedUser = (email: string, password: string, name: string, role: 'fan' | 'admin') => {
    const user: AuthUser = { id: `user-${nextId++}`, email, name, role }
    const token = `token-${user.id}`
    usersByEmail.set(email, { user, password })
    usersByToken.set(token, user)
    return { user, token }
  }

  const service: AuthService = {
    async signup(input: SignupInput) {
      signupCalls.push(input)
      if (usersByEmail.has(input.email)) {
        throw new AppError(409, 'An account with this email already exists.')
      }
      const { user, token } = seedUser(input.email, input.password, input.name, 'fan')
      return { token, user }
    },

    async login(input: LoginInput) {
      const record = usersByEmail.get(input.email)
      if (!record || record.password !== input.password) {
        throw new AppError(401, 'Invalid email or password.')
      }
      const token = `token-${record.user.id}`
      usersByToken.set(token, record.user)
      return { token, user: record.user }
    },

    async verifyToken(token: string) {
      return usersByToken.get(token) ?? null
    },
  }

  return { service, seedUser, signupCalls }
}

describe('Phase 1 API contract and auth', () => {
  let tempDist: string
  let app: ReturnType<typeof createApp>
  let fanToken: string
  let adminToken: string
  let fakeAuth: ReturnType<typeof createFakeAuthService>

  before(() => {
    tempDist = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-dist-'))
    fs.mkdirSync(path.join(tempDist, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(tempDist, 'index.html'), '<!doctype html><html><body>Krikbuzz Test</body></html>')
    fs.writeFileSync(path.join(tempDist, 'assets', 'app.js'), 'console.log("ok")')

    fakeAuth = createFakeAuthService()
    fanToken = fakeAuth.seedUser('fan@example.com', 'password123', 'Test Fan', 'fan').token
    adminToken = fakeAuth.seedUser('admin@example.com', 'password123', 'Test Admin', 'admin').token

    app = createApp({ authService: fakeAuth.service, frontendDistPath: tempDist })
  })

  after(() => {
    fs.rmSync(tempDist, { recursive: true, force: true })
  })

  it('GET /api/health returns {"status":"ok"}', async () => {
    const res = await request(app).get('/api/health')
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { status: 'ok' })
  })

  it('POST /api/auth/signup creates a fan account and ignores client-sent role', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ name: '  New Fan  ', email: '  NEWFAN@Example.com ', password: 'password123', role: 'admin' })

    assert.equal(res.status, 201)
    assert.equal(typeof res.body.token, 'string')
    assert.ok(res.body.token.length > 0)
    assert.equal(res.body.user.email, 'newfan@example.com')
    assert.equal(res.body.user.name, 'New Fan')
    assert.equal(res.body.user.role, 'fan')
    assert.deepEqual(fakeAuth.signupCalls.at(-1), {
      name: 'New Fan',
      email: 'newfan@example.com',
      password: 'password123',
    })
  })

  it('POST /api/auth/signup rejects invalid inputs and duplicate emails', async () => {
    const badName = await request(app)
      .post('/api/auth/signup')
      .send({ name: '   ', email: 'a@example.com', password: 'password123' })
    assert.equal(badName.status, 400)

    const badEmail = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Fan', email: 'not-an-email', password: 'password123' })
    assert.equal(badEmail.status, 400)

    const shortPassword = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Fan', email: 'short@example.com', password: 'short' })
    assert.equal(shortPassword.status, 400)

    const duplicate = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Fan', email: 'fan@example.com', password: 'password123' })
    assert.equal(duplicate.status, 409)
  })

  it('POST /api/auth/signup rejects malformed JSON', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .set('Content-Type', 'application/json')
      .send('{bad json')

    assert.equal(res.status, 400)
    assert.equal(res.body.error, 'Invalid JSON request body.')
  })

  it('POST /api/auth/login returns token and server-side role for fan and admin', async () => {
    const fanRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'FAN@example.com', password: 'password123' })
    assert.equal(fanRes.status, 200)
    assert.equal(typeof fanRes.body.token, 'string')
    assert.equal(fanRes.body.user.role, 'fan')

    const adminRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: 'password123' })
    assert.equal(adminRes.status, 200)
    assert.equal(typeof adminRes.body.token, 'string')
    assert.equal(adminRes.body.user.role, 'admin')
  })

  it('POST /api/auth/login rejects missing or wrong credentials', async () => {
    const missing = await request(app).post('/api/auth/login').send({ email: 'fan@example.com' })
    assert.equal(missing.status, 400)

    const wrong = await request(app)
      .post('/api/auth/login')
      .send({ email: 'fan@example.com', password: 'wrongpassword' })
    assert.equal(wrong.status, 401)
  })

  it('POST /api/matches/:id/simulate requires a valid Bearer token', async () => {
    const missing = await request(app).post('/api/matches/demo/simulate').send({ action: 'start' })
    assert.equal(missing.status, 401)

    const basic = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', 'Basic abc123')
      .send({ action: 'start' })
    assert.equal(basic.status, 401)

    const invalid = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', 'Bearer nope')
      .send({ action: 'start' })
    assert.equal(invalid.status, 401)
  })

  it('POST /api/matches/:id/simulate returns 403 for a fan', async () => {
    const res = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ action: 'start' })

    assert.equal(res.status, 403)
    assert.equal(res.body.error, 'Admin access required.')
  })

  it('POST /api/matches/:id/simulate succeeds as placeholder for an admin', async () => {
    const res = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'start' })

    assert.equal(res.status, 200)
    assert.equal(res.body.status, 'placeholder')
    assert.equal(res.body.matchId, 'demo')
    assert.equal(res.body.action, 'start')

    const badAction = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'pause' })
    assert.equal(badAction.status, 400)
  })

  it('returns JSON 404 for unknown /api routes', async () => {
    const res = await request(app).get('/api/does-not-exist')
    assert.equal(res.status, 404)
    assert.equal(res.body.error, 'API route not found.')
  })

  it('serves built frontend files and falls back to index.html for SPA routes', async () => {
    const rootRes = await request(app).get('/')
    assert.equal(rootRes.status, 200)
    assert.match(rootRes.text, /Krikbuzz Test/)

    const spaRes = await request(app).get('/match/demo/overview')
    assert.equal(spaRes.status, 200)
    assert.match(spaRes.text, /Krikbuzz Test/)

    const assetRes = await request(app).get('/assets/app.js')
    assert.equal(assetRes.status, 200)
    assert.match(assetRes.text, /console\.log\("ok"\)/)
  })
})

describe('auth middleware unit tests', () => {
  it('requireRole returns 401 when req.user is missing', () => {
    let statusCode = 0
    let jsonBody: unknown = null
    let nextCalled = false

    const middleware = requireRole('admin')
    middleware(
      {} as Parameters<typeof middleware>[0],
      {
        status(code: number) {
          statusCode = code
          return this
        },
        json(body: unknown) {
          jsonBody = body
          return this
        },
      } as unknown as Parameters<typeof middleware>[1],
      () => {
        nextCalled = true
      },
    )

    assert.equal(nextCalled, false)
    assert.equal(statusCode, 401)
    assert.deepEqual(jsonBody, { error: 'Authentication required.' })
  })

  it('createRequireAuth accepts case-insensitive Bearer prefix', async () => {
    const fake = createFakeAuthService()
    const { token, user } = fake.seedUser('u@example.com', 'password123', 'Case Fan', 'fan')
    const middleware = createRequireAuth(fake.service)

    const req = { headers: { authorization: `bearer ${token}` } } as Parameters<typeof middleware>[0]
    let nextCalled = false

    await middleware(
      req,
      {
        status() {
          throw new Error('Unexpected status call')
        },
      } as unknown as Parameters<typeof middleware>[1],
      () => {
        nextCalled = true
      },
    )

    assert.equal(nextCalled, true)
    assert.deepEqual(req.user, user)
  })
})

describe('Google OAuth start, exchange, and PKCE security', () => {
  it('validates redirectTo origins, returns OAuth start URL, exchanges code, and rejects tampered PKCE tokens', async () => {
    const oauthUser: AuthUser = {
      id: 'google-u-1',
      email: 'google.fan@example.com',
      name: 'Google Fan',
      role: 'fan',
    }
    const stubAuth: AuthService = {
      async signup() {
        throw new Error('unused')
      },
      async login() {
        throw new Error('unused')
      },
      async verifyToken(tok) {
        return tok === 'google-jwt' ? oauthUser : null
      },
      async startGoogleOAuth(redirectTo) {
        return { url: `https://accounts.example.test/auth?redirect_to=${encodeURIComponent(redirectTo)}`, pkceToken: 'sealed-pkce' }
      },
      async exchangeGoogleOAuth({ code, pkceToken }) {
        if (code !== 'good-code' || pkceToken !== 'sealed-pkce') {
          throw new AppError(401, 'Invalid Google code')
        }
        return { token: 'google-jwt', user: oauthUser }
      },
    }

    const app = createApp({
      authService: stubAuth,
      allowedOrigins: ['https://krikbuzzlivebc.vercel.app'],
    })

    const badUrl = await request(app).post('/api/auth/google/start').send({ redirectTo: 'not-a-url' })
    assert.equal(badUrl.status, 400)

    const evilRedirect = await request(app)
      .post('/api/auth/google/start')
      .set('Origin', 'https://krikbuzzlivebc.vercel.app')
      .send({ redirectTo: 'https://evil-phishing.example.com/' })
    assert.equal(evilRedirect.status, 403)

    const okStart = await request(app)
      .post('/api/auth/google/start')
      .set('Origin', 'https://krikbuzzlivebc.vercel.app')
      .send({ redirectTo: 'https://krikbuzzlivebc.vercel.app/' })
    assert.equal(okStart.status, 200)
    assert.equal(okStart.body.pkceToken, 'sealed-pkce')
    assert.match(okStart.body.url, /accounts\.example\.test/)

    const missingCode = await request(app).post('/api/auth/google/exchange').send({ pkceToken: 'sealed-pkce' })
    assert.equal(missingCode.status, 400)

    const okExchange = await request(app)
      .post('/api/auth/google/exchange')
      .set('Origin', 'https://krikbuzzlivebc.vercel.app')
      .send({ code: 'good-code', pkceToken: 'sealed-pkce' })
    assert.equal(okExchange.status, 200)
    assert.equal(okExchange.body.token, 'google-jwt')
    assert.equal(okExchange.body.user.role, 'fan')

    // Real createSupabaseAuthService generates RFC 7636 S256 PKCE verifier/challenge, seals verifier, and exchanges code
    const realAuth = createSupabaseAuthService({
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-key',
      supabaseServiceRoleKey: 'service-role-secret-for-unit-test',
    })
    const started = await realAuth.startGoogleOAuth!('https://krikbuzzlivebc.vercel.app/')
    const authUrl = new URL(started.url)
    assert.equal(authUrl.origin + authUrl.pathname, 'https://example.supabase.co/auth/v1/authorize')
    assert.equal(authUrl.searchParams.get('provider'), 'google')
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 's256')
    const challenge = authUrl.searchParams.get('code_challenge')
    assert.ok(challenge && challenge.length > 20)
    assert.ok(started.pkceToken.length > 20)

    // Verify PKCE exchange posts matching code_verifier (whose SHA-256 equals code_challenge)
    const originalFetch = globalThis.fetch
    let capturedVerifier = ''
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (urlStr === 'https://example.supabase.co/auth/v1/token?grant_type=pkce') {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { auth_code?: string; code_verifier?: string }
        assert.equal(parsedBody.auth_code, 'live-auth-code')
        capturedVerifier = parsedBody.code_verifier ?? ''
        return new Response(JSON.stringify({ error_description: 'Mocked invalid code' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return originalFetch(input, init)
    }) as typeof fetch

    try {
      await assert.rejects(
        () => realAuth.exchangeGoogleOAuth!({ code: 'live-auth-code', pkceToken: started.pkceToken }),
        /Mocked invalid code/,
      )
      assert.ok(capturedVerifier.length >= 32)
      assert.equal(crypto.createHash('sha256').update(capturedVerifier).digest('base64url'), challenge)
    } finally {
      globalThis.fetch = originalFetch
    }

    await assert.rejects(
      () => realAuth.exchangeGoogleOAuth!({ code: 'abc', pkceToken: `${started.pkceToken}tampered` }),
      /expired or invalid/i,
    )
  })
})

describe('Admin role end-to-end: ADMIN_EMAILS, Supabase server-only role checks, expired tokens, and simulator pause/resume safety', () => {
  it('enforces RLS lockout on profiles in schema.sql and promotes only ADMIN_EMAILS on Supabase signup', async () => {
    const schemaPath = path.resolve(process.cwd(), 'supabase/schema.sql')
    const schemaSql = fs.readFileSync(schemaPath, 'utf8')
    assert.match(schemaSql, /alter table public\.profiles enable row level security/i)
    assert.match(schemaSql, /revoke all on table public\.profiles from anon, authenticated/i)
    assert.match(schemaSql, /grant all on table public\.profiles to service_role/i)
    assert.doesNotMatch(schemaSql, /create policy .* on public\.profiles/i)

    assert.deepEqual(
      parseEmailList(' Admin@Example.com , boss@example.com , admin@example.com , '),
      ['admin@example.com', 'boss@example.com'],
    )

    const insertedProfiles: Array<{ id: string; name: string; role: string }> = []
    const originalFetch = globalThis.fetch

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const parsed = new URL(urlStr)

      if (parsed.pathname === '/auth/v1/admin/users' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { email?: string; email_confirm?: boolean }
        const normalizedEmail = (body.email ?? '').trim().toLowerCase()
        if (normalizedEmail === 'existing-admin@example.com') {
          return new Response(
            JSON.stringify({ msg: 'A user with this email address has already been registered' }),
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const uid = normalizedEmail === 'boss@example.com'
          ? 'admin-uid-1'
          : normalizedEmail === 'unverified-admin@example.com'
            ? 'unverified-uid-1'
            : 'fan-uid-1'
        const emailConfirmedAt =
          normalizedEmail === 'unverified-admin@example.com' ? null : new Date().toISOString()
        return new Response(
          JSON.stringify({
            id: uid,
            email: normalizedEmail,
            email_confirmed_at: emailConfirmedAt,
            app_metadata: {},
            user_metadata: {},
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (parsed.pathname === '/rest/v1/profiles' && init?.method === 'POST') {
        const raw = JSON.parse(String(init.body ?? '{}')) as
          | { id: string; name: string; role: string }
          | Array<{ id: string; name: string; role: string }>
        const row = Array.isArray(raw) ? raw[0] : raw
        insertedProfiles.push(row)
        return new Response(JSON.stringify(row), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      }

      if (parsed.pathname === '/auth/v1/token' && parsed.searchParams.get('grant_type') === 'password') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { email?: string }
        const token = body.email === 'boss@example.com' ? 'jwt-admin-boss' : 'jwt-fan-normal'
        const uid = body.email === 'boss@example.com' ? 'admin-uid-1' : 'fan-uid-1'
        return new Response(
          JSON.stringify({
            access_token: token,
            refresh_token: 'mock-refresh-token',
            token_type: 'bearer',
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: {
              id: uid,
              aud: 'authenticated',
              role: 'authenticated',
              email: body.email,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (parsed.pathname === '/auth/v1/user') {
        const authHeader =
          init?.headers instanceof Headers
            ? init.headers.get('authorization')
            : (init?.headers as Record<string, string> | undefined)?.Authorization ??
              (init?.headers as Record<string, string> | undefined)?.authorization
        const token = String(authHeader ?? '').replace(/^Bearer\s+/i, '')
        if (token === 'expired-jwt') {
          return new Response(JSON.stringify({ message: 'invalid JWT: token is expired' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        const isBoss = token === 'jwt-admin-boss'
        return new Response(
          JSON.stringify({
            id: isBoss ? 'admin-uid-1' : 'fan-uid-1',
            email: isBoss ? 'boss@example.com' : 'regular@example.com',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (parsed.pathname === '/rest/v1/profiles' && (!init?.method || init.method === 'GET')) {
        const idParam = parsed.searchParams.get('id') ?? ''
        const isBoss = idParam === 'eq.admin-uid-1'
        const profile = {
          id: isBoss ? 'admin-uid-1' : 'fan-uid-1',
          name: isBoss ? 'Boss Admin' : 'Regular Fan',
          role: isBoss ? 'admin' : 'fan',
        }
        return new Response(JSON.stringify(profile), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }

      return originalFetch(input, init)
    }) as typeof fetch

    try {
      const authService = createSupabaseAuthService({
        supabaseUrl: 'https://example.supabase.co',
        supabaseAnonKey: 'anon-key',
        supabaseServiceRoleKey: 'service-role-secret-test',
        adminEmails: [
          'boss@example.com',
          'existing-admin@example.com',
          'unverified-admin@example.com',
        ],
      })

      const app = createApp({ authService })

      // 1. Regular signup passing role: "admin" in request body MUST still get 'fan'
      const tamperedSignup = await request(app)
        .post('/api/auth/signup')
        .send({ name: 'Regular Fan', email: 'regular@example.com', password: 'password123', role: 'admin' })
      assert.equal(tamperedSignup.status, 201)
      assert.equal(tamperedSignup.body.user.role, 'fan')

      // 2. Listed ADMIN_EMAILS email (case-insensitive) gets 'admin' when email is verified by Supabase
      const adminSignup = await request(app)
        .post('/api/auth/signup')
        .send({ name: 'Boss Admin', email: 'BOSS@example.com', password: 'password123' })
      assert.equal(adminSignup.status, 201)
      assert.equal(adminSignup.body.user.role, 'admin')

      // 2b. Listed ADMIN_EMAILS email whose Supabase email is NOT confirmed must NOT become admin
      const unverifiedRes = await request(app)
        .post('/api/auth/signup')
        .send({ name: 'Unverified User', email: 'unverified-admin@example.com', password: 'password123' })
      assert.equal(unverifiedRes.status, 201)
      assert.equal(unverifiedRes.body.user.role, 'fan')

      // 2c. Duplicate signup of an existing admin email returns 409 and never touches profiles
      const profileCountBeforeDup = insertedProfiles.length
      const dupAdminRes = await request(app)
        .post('/api/auth/signup')
        .send({ name: 'Attacker Claim', email: 'existing-admin@example.com', password: 'password123', role: 'admin' })
      assert.equal(dupAdminRes.status, 409)
      assert.equal(insertedProfiles.length, profileCountBeforeDup)

      // 2d. Warning is logged if ADMIN_EMAILS exceeds 3 addresses
      const warnings: string[] = []
      assert.equal(warnIfTooManyAdminEmails(['a@x.com', 'b@x.com', 'c@x.com'], (m) => warnings.push(m)), false)
      assert.equal(warnings.length, 0)
      assert.equal(
        warnIfTooManyAdminEmails(['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com'], (m) => warnings.push(m)),
        true,
      )
      assert.equal(warnings.length, 1)
      assert.match(warnings[0], /ADMIN_EMAILS.*4|>3/)

      assert.deepEqual(
        insertedProfiles.map((p) => ({ id: p.id, role: p.role })),
        [
          { id: 'fan-uid-1', role: 'fan' },
          { id: 'admin-uid-1', role: 'admin' },
          { id: 'unverified-uid-1', role: 'fan' },
        ],
      )

      // 3. Test /simulate against no token (401), expired token (401), fan token (403), admin token (200)
      const noTokenRes = await request(app).post('/api/matches/demo/simulate').send({ action: 'start' })
      assert.equal(noTokenRes.status, 401)

      const expiredRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', 'Bearer expired-jwt')
        .send({ action: 'start' })
      assert.equal(expiredRes.status, 401)

      const fanRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${tamperedSignup.body.token}`)
        .send({ action: 'start' })
      assert.equal(fanRes.status, 403)
      assert.equal(fanRes.body.error, 'Admin access required.')

      const adminRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminSignup.body.token}`)
        .send({ action: 'stop' })
      assert.equal(adminRes.status, 200)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('stopping and starting simulator preserves predictions, WS reconnect, and full loop continuity', async () => {
    const ballStore = createInMemoryBallStore()
    const predictionStore = createInMemoryPredictionStore()
    const fakeAuth = createFakeAuthService()
    const fanToken = fakeAuth.seedUser('fan@example.com', 'password123', 'Fan', 'fan').token
    const adminToken = fakeAuth.seedUser('admin@example.com', 'password123', 'Admin', 'admin').token

    let hub: ReturnType<typeof attachWebSocketServer> | undefined
    const scorer = createOverScorer({
      ballStore,
      predictionStore,
      matchId: DEMO_MATCH_ID,
    })

    const sim = createMatchSimulator({
      ballStore,
      intervalMs: 25,
      onBall: (event) => hub?.broadcast(event),
      onAfterBall: (event, cycleBalls) => scorer.scheduleSettle(event, cycleBalls),
    })

    const app = createApp({
      authService: fakeAuth.service,
      ballStore,
      predictionStore,
      simulator: sim,
      simulatorEnabled: true,
    })

    const server = http.createServer(app)
    hub = attachWebSocketServer(server, ballStore)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      await sim.init()
      // Advance 3 balls into Cycle 1 Over 1
      await sim.step()
      await sim.step()
      await sim.step()

      const startRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'start' })
      assert.equal(startRes.status, 200)
      assert.equal(startRes.body.running, true)

      const stopRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'stop' })
      assert.equal(stopRes.status, 200)
      assert.equal(stopRes.body.running, false)

      const matchesWhileStopped = await request(app).get('/api/matches')
      const demoStopped = matchesWhileStopped.body.matches.find((m: { id: string }) => m.id === 'demo')
      assert.equal(demoStopped.simulatorRunning, false)
      assert.equal(demoStopped.simulatorEnabled, true)
      assert.equal(demoStopped.currentCycle, 1)
      assert.equal(demoStopped.latestSeq, 3)

      // Predictions remain intact while stopped (Over 2 is open and accepted; Over 1 is locked)
      const predRes = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ innings: 2, over: 2, bucket: '6-10' })
      assert.equal(predRes.status, 201)

      // Reconnect while stopped still delivers missed balls 2..3 cleanly
      const { WebSocket } = await import('ws')
      const replayed = await new Promise<BallEvent[]>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=1`)
        const list: BallEvent[] = []
        const t = setTimeout(() => {
          ws.close()
          resolve(list)
        }, 1500)
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw)) as BallEvent
          if (msg.type === 'ball') {
            list.push(msg)
            if (list.length === 2) {
              clearTimeout(t)
              ws.close()
              resolve(list)
            }
          }
        })
        ws.once('error', reject)
      })
      assert.deepEqual(replayed.map((b) => b.seq), [2, 3])

      // Resume simulator and run through end of Cycle 1 into Cycle 2
      const resumeRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'start' })
      assert.equal(resumeRes.status, 200)
      assert.equal(resumeRes.body.running, true)

      const matchesWhileRunning = await request(app).get('/api/matches')
      const demoRunning = matchesWhileRunning.body.matches.find((m: { id: string }) => m.id === 'demo')
      assert.equal(demoRunning.simulatorRunning, true)

      const loopDeadline = Date.now() + 4000
      while (Date.now() < loopDeadline) {
        const balls = await ballStore.getBallsSince(DEMO_MATCH_ID, 0)
        if (balls.length >= DEMO_SCRIPT.length + 2) break
        await new Promise((r) => setTimeout(r, 30))
      }
      sim.stop()
      await scorer.settlePendingNow()

      const allBalls = await ballStore.getBallsSince(DEMO_MATCH_ID, 0)
      assert.ok(allBalls.length >= DEMO_SCRIPT.length + 2)
      assert.equal(allBalls[allBalls.length - 1].cycle, 2)
      for (let i = 1; i < allBalls.length; i += 1) {
        assert.equal(allBalls[i].seq, allBalls[i - 1].seq + 1)
      }

      const lb = await request(app).get('/api/matches/demo/leaderboard')
      assert.equal(lb.status, 200)
      assert.equal(lb.body.leaderboard.length, 1)
      assert.ok(lb.body.leaderboard[0].settledCount >= 1)
    } finally {
      sim.stop()
      scorer.stop()
      await hub.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('GET /api/auth/me returns server-verified fan/admin roles, rejects missing/expired tokens, changes no simulator state, and renders role-separated frontend bundle', async () => {
    const ballStore = createInMemoryBallStore()
    const fakeAuth = createFakeAuthService()
    const fanToken = fakeAuth.seedUser('fan@example.com', 'password123', 'Fan User', 'fan').token
    const adminToken = fakeAuth.seedUser('admin@example.com', 'password123', 'Admin User', 'admin').token
    const sim = createMatchSimulator({ ballStore, intervalMs: 2000 })
    const app = createApp({
      authService: fakeAuth.service,
      ballStore,
      simulator: sim,
      simulatorEnabled: true,
    })

    const noTok = await request(app).get('/api/auth/me')
    assert.equal(noTok.status, 401)

    const expTok = await request(app).get('/api/auth/me').set('Authorization', 'Bearer expired-or-unknown-jwt')
    assert.equal(expTok.status, 401)

    const fanMe = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${fanToken}`)
    assert.equal(fanMe.status, 200)
    assert.equal(fanMe.body.user.role, 'fan')
    assert.equal(fanMe.body.user.email, 'fan@example.com')

    const adminMe = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${adminToken}`)
    assert.equal(adminMe.status, 200)
    assert.equal(adminMe.body.user.role, 'admin')
    assert.equal(adminMe.body.user.email, 'admin@example.com')

    // Demo simulator state must remain completely untouched by GET /api/auth/me (stopped -> stopped, started -> started)
    assert.equal(sim.isRunning(), false)
    sim.start()
    const adminMeWhileRunning = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${adminToken}`)
    assert.equal(adminMeWhileRunning.status, 200)
    assert.equal(sim.isRunning(), true)
    sim.stop()

    // Also verify createSupabaseAuthService /auth/me expired JWT rejection & profiles table lookup end-to-end
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const parsed = new URL(urlStr)
      if (parsed.pathname === '/auth/v1/user') {
        const hdr =
          init?.headers instanceof Headers
            ? init.headers.get('authorization')
            : (init?.headers as Record<string, string> | undefined)?.Authorization ??
              (init?.headers as Record<string, string> | undefined)?.authorization
        const tok = String(hdr ?? '').replace(/^Bearer\s+/i, '')
        if (tok === 'expired-jwt') {
          return new Response(JSON.stringify({ message: 'invalid JWT: token is expired' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(
          JSON.stringify({
            id: tok === 'adm-tok' ? 'adm-1' : 'fan-1',
            email: tok === 'adm-tok' ? 'adm@example.com' : 'fan@example.com',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (parsed.pathname === '/rest/v1/profiles') {
        const isAdm = (parsed.searchParams.get('id') ?? '') === 'eq.adm-1'
        return new Response(
          JSON.stringify({
            id: isAdm ? 'adm-1' : 'fan-1',
            name: isAdm ? 'Admin Name' : 'Fan Name',
            role: isAdm ? 'admin' : 'fan',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return originalFetch(input, init)
    }) as typeof fetch

    try {
      const sbAuth = createSupabaseAuthService({
        supabaseUrl: 'https://example.supabase.co',
        supabaseAnonKey: 'anon-key',
        supabaseServiceRoleKey: 'service-role-secret-test',
      })
      const sbApp = createApp({ authService: sbAuth, ballStore, simulator: sim })

      const sbExp = await request(sbApp).get('/api/auth/me').set('Authorization', 'Bearer expired-jwt')
      assert.equal(sbExp.status, 401)
      const sbFan = await request(sbApp).get('/api/auth/me').set('Authorization', 'Bearer fan-tok')
      assert.equal(sbFan.status, 200)
      assert.equal(sbFan.body.user.role, 'fan')
      const sbAdm = await request(sbApp).get('/api/auth/me').set('Authorization', 'Bearer adm-tok')
      assert.equal(sbAdm.status, 200)
      assert.equal(sbAdm.body.user.role, 'admin')
      assert.equal(sim.isRunning(), false)
    } finally {
      globalThis.fetch = originalFetch
    }

    // Verify built frontend contains /api/auth/me, role markers, and does not use /simulate for role checks
    const assetsDir = path.resolve(process.cwd(), '../frontend/dist/assets')
    if (fs.existsSync(assetsDir)) {
      const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'))
      const bundle = jsFiles.map((f) => fs.readFileSync(path.join(assetsDir, f), 'utf8')).join('\n')
      assert.match(bundle, /Admin access required/)
      assert.match(bundle, /Open Admin console/)
      assert.match(bundle, /Account Role:/)
      assert.match(bundle, /\/api\/auth\/me/)
    }
  })

  it('adaptive simulator timer catches up late ticks without accumulating drift', async () => {
    const baseStore = createInMemoryBallStore()
    let virtualNow = 10_000
    let nextTimerId = 1
    const scheduled = new Map<number, { runAt: number; fn: () => void }>()
    const timestamps: number[] = []
    let callNum = 0

    const slowOnceStore: typeof baseStore = {
      ...baseStore,
      async insertBall(input) {
        callNum += 1
        if (callNum === 1) {
          // Simulate a 1600ms slow DB insert inside a 2000ms cadence -> next tick must catch up!
          virtualNow += 1600
        }
        const stored = await baseStore.insertBall(input)
        timestamps.push(virtualNow)
        return stored
      },
    }

    const sim = createMatchSimulator({
      ballStore: slowOnceStore,
      intervalMs: 2000,
      clock: {
        now: () => virtualNow,
        setTimeout(fn, ms) {
          const id = nextTimerId++
          scheduled.set(id, { runAt: virtualNow + ms, fn })
          return id as unknown as ReturnType<typeof setTimeout>
        },
        clearTimeout(id) {
          scheduled.delete(Number(id))
        },
      },
    })

    await sim.init()
    sim.start()

    for (let i = 0; i < 4; i += 1) {
      let earliestId: number | null = null
      let earliestTime = Number.POSITIVE_INFINITY
      for (const [id, entry] of scheduled.entries()) {
        if (entry.runAt < earliestTime) {
          earliestTime = entry.runAt
          earliestId = id
        }
      }
      assert.ok(earliestId !== null, `Expected timer for tick ${i + 1}`)
      const entry = scheduled.get(earliestId)!
      scheduled.delete(earliestId)
      virtualNow = entry.runAt
      entry.fn()
      await new Promise((r) => setImmediate(r))
      await new Promise((r) => setImmediate(r))
    }
    sim.stop()

    assert.equal(timestamps.length, 4)
    // Tick 1 triggered at 12000, stalled 1600ms -> finished at 13600; tick 2 still fires on deadline 14000 (400ms gap, no drift!)
    assert.deepEqual(timestamps, [13600, 14000, 16000, 18000])
    assert.equal(timestamps[1] - timestamps[0], 400)
    assert.equal(timestamps[2] - timestamps[1], 2000)
    assert.equal(timestamps[3] - timestamps[2], 2000)
  })
})

describe('Auth brute-force rate limiting, proxy IP extraction, and bounded memory cleanup', () => {
  it('limits failed logins by IP+email and by IP, returns 429 + Retry-After, resets after window, never blocks valid logins, uses proxy client IP, and cleans up old entries', async () => {
    let fakeNow = 1_000_000
    const loginIpLimiter = createUserRateLimiter({
      maxRequests: 20,
      windowMs: 60_000,
      cleanupIntervalMs: 30_000,
      now: () => fakeNow,
    })
    const loginIpEmailLimiter = createUserRateLimiter({
      maxRequests: 10,
      windowMs: 60_000,
      cleanupIntervalMs: 30_000,
      now: () => fakeNow,
    })
    const signupIpLimiter = createUserRateLimiter({
      maxRequests: 100,
      windowMs: 10 * 60_000,
      cleanupIntervalMs: 60_000,
      now: () => fakeNow,
    })
    const signupIpEmailLimiter = createUserRateLimiter({
      maxRequests: 5,
      windowMs: 10 * 60_000,
      cleanupIntervalMs: 60_000,
      now: () => fakeNow,
    })

    const fakeAuth = createFakeAuthService()
    const secretPass = 'SuperSecretCricket#99'
    const wrongPass = 'WrongGuessPassword#11'
    fakeAuth.seedUser('target@example.com', secretPass, 'Target User', 'fan')
    fakeAuth.seedUser('other@example.com', secretPass, 'Other User', 'fan')

    const app = createApp({
      authService: fakeAuth.service,
      authRateLimiters: {
        loginIpLimiter,
        loginIpEmailLimiter,
        signupIpLimiter,
        signupIpEmailLimiter,
      },
    })

    // Wrong email vs wrong password must return the exact same error message and never log passwords.
    const capturedLogs: string[] = []
    const origLog = console.log
    const origWarn = console.warn
    const origErr = console.error
    console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '))
    console.warn = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '))
    console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '))

    try {
      const wrongEmailRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ email: 'nobody@example.com', password: wrongPass })
      const wrongPassRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.11')
        .send({ email: 'target@example.com', password: wrongPass })

      assert.equal(wrongEmailRes.status, 401)
      assert.equal(wrongPassRes.status, 401)
      assert.equal(wrongEmailRes.body.error, wrongPassRes.body.error)

      // Successful login with valid credentials works cleanly and resets per-(ip, email) bucket.
      const validLogin = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '9.9.9.9, 203.0.113.11') // trust proxy=1 uses rightmost proxy hop 203.0.113.11
        .send({ email: 'TARGET@example.com', password: secretPass })
      assert.equal(validLogin.status, 200)

      // Repeated valid logins (e.g. judge test reruns up to per-IP cap) are not blocked by per-email limit.
      for (let i = 0; i < 11; i += 1) {
        const res = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '203.0.113.12')
          .send({ email: 'target@example.com', password: secretPass })
        assert.equal(res.status, 200)
      }

      // 10 failed logins from IP 203.0.113.20 against target@example.com -> 11th returns 429 + Retry-After + JSON { error }.
      for (let i = 0; i < 10; i += 1) {
        const failRes = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '203.0.113.20')
          .send({ email: 'Target@example.com', password: wrongPass })
        assert.equal(failRes.status, 401)
      }
      const blockedByIpEmail = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.20')
        .send({ email: 'target@example.com', password: secretPass })
      assert.equal(blockedByIpEmail.status, 429)
      assert.ok(Number(blockedByIpEmail.headers['retry-after']) >= 1)
      assert.equal(typeof blockedByIpEmail.body.error, 'string')

      // Another legitimate user on the same IP 203.0.113.20 is NOT blocked while per-IP (20/min) has room.
      const otherUserSameIp = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.20')
        .send({ email: 'other@example.com', password: secretPass })
      assert.equal(otherUserSameIp.status, 200)

      // Different client IP behind Render proxy is unaffected (even across private ingress proxy hops or CF-Connecting-IP).
      const multiHopProxy = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '9.9.9.9, 203.0.113.99, 10.200.1.8')
        .send({ email: 'target@example.com', password: secretPass })
      assert.equal(multiHopProxy.status, 200)

      const cfProxy = await request(app)
        .post('/api/auth/login')
        .set('CF-Connecting-IP', '198.51.100.77')
        .set('X-Forwarded-For', '198.51.100.77, 172.70.1.2')
        .send({ email: 'target@example.com', password: secretPass })
      assert.equal(cfProxy.status, 200)

      // Rotating proxy hops in X-Forwarded-For with same CF-Connecting-IP still share the real client IP bucket.
      for (let i = 0; i < 10; i += 1) {
        const failRes = await request(app)
          .post('/api/auth/login')
          .set('CF-Connecting-IP', '198.51.100.77')
          .set('X-Forwarded-For', `198.51.100.77, 172.70.1.${10 + i}`)
          .send({ email: 'target@example.com', password: wrongPass })
        assert.equal(failRes.status, 401)
      }
      const blockedAcrossRotatingProxies = await request(app)
        .post('/api/auth/login')
        .set('CF-Connecting-IP', '198.51.100.77')
        .set('X-Forwarded-For', '198.51.100.77, 172.70.9.99')
        .send({ email: 'target@example.com', password: secretPass })
      assert.equal(blockedAcrossRotatingProxies.status, 429)

      // Spoofed True-Client-IP must be ignored and cannot bypass the rate-limit key.
      for (let i = 0; i < 10; i += 1) {
        const failRes = await request(app)
          .post('/api/auth/login')
          .set('True-Client-IP', `198.51.100.${150 + i}`)
          .set('X-Forwarded-For', '203.0.113.55')
          .send({ email: 'spoofcheck@example.com', password: wrongPass })
        assert.equal(failRes.status, 401)
      }
      const blockedDespiteTrueClientIp = await request(app)
        .post('/api/auth/login')
        .set('True-Client-IP', '198.51.100.250')
        .set('X-Forwarded-For', '203.0.113.55')
        .send({ email: 'spoofcheck@example.com', password: wrongPass })
      assert.equal(blockedDespiteTrueClientIp.status, 429)
      assert.ok(Number(blockedDespiteTrueClientIp.headers['retry-after']) >= 1)

      // Burning through the remaining per-IP quota across distinct emails hits per-IP 20/min cap.
      for (let i = 0; i < 8; i += 1) {
        const r = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '203.0.113.20')
          .send({ email: `other${i}@example.com`, password: wrongPass })
        assert.equal(r.status, 401)
      }
      const blockedByIp = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.20')
        .send({ email: 'fresh@example.com', password: secretPass })
      assert.equal(blockedByIp.status, 429)
      assert.ok(Number(blockedByIp.headers['retry-after']) >= 1)

      // Signup limiter: creating 30 different accounts quickly from one IP works cleanly (limit 100/10min per IP),
      // while exceeding 100 per IP or 5 per (ip|email) returns 429.
      for (let i = 0; i < 30; i += 1) {
        const s = await request(app)
          .post('/api/auth/signup')
          .set('X-Forwarded-For', '198.51.100.5')
          .send({ name: `Fan ${i}`, email: `signup${i}@example.com`, password: secretPass })
        assert.equal(s.status, 201)
      }
      for (let i = 0; i < 5; i += 1) {
        const sameEmail = await request(app)
          .post('/api/auth/signup')
          .set('X-Forwarded-For', '198.51.100.6')
          .send({ name: 'Dup Fan', email: 'same@example.com', password: 'short' })
        assert.equal(sameEmail.status, 400)
      }
      const signupIpEmailBlocked = await request(app)
        .post('/api/auth/signup')
        .set('X-Forwarded-For', '198.51.100.6')
        .send({ name: 'Dup Fan', email: 'same@example.com', password: secretPass })
      assert.equal(signupIpEmailBlocked.status, 429)
      assert.ok(Number(signupIpEmailBlocked.headers['retry-after']) >= 1)

      for (let i = 30; i < 100; i += 1) {
        const s = await request(app)
          .post('/api/auth/signup')
          .set('X-Forwarded-For', '198.51.100.5')
          .send({ name: `Fan ${i}`, email: `signup${i}@example.com`, password: secretPass })
        assert.equal(s.status, 201)
      }
      const signupBlocked = await request(app)
        .post('/api/auth/signup')
        .set('X-Forwarded-For', '198.51.100.5')
        .send({ name: 'Fan 101', email: 'signup101@example.com', password: secretPass })
      assert.equal(signupBlocked.status, 429)
      assert.ok(Number(signupBlocked.headers['retry-after']) >= 1)
      assert.equal(typeof signupBlocked.body.error, 'string')

      // Advancing past 1 minute resets login limit AND periodic cleanup evicts old expired entries.
      assert.ok((loginIpLimiter.size?.() ?? 0) >= 4)
      fakeNow += 61_000
      const loginAfterReset = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.20')
        .send({ email: 'target@example.com', password: secretPass })
      assert.equal(loginAfterReset.status, 200)
      assert.equal(loginIpLimiter.size?.(), 1)

      // Advancing past 10 minutes resets signup limit and cleans up expired entries.
      fakeNow += 10 * 60_000 + 1000
      const signupAfterReset = await request(app)
        .post('/api/auth/signup')
        .set('X-Forwarded-For', '198.51.100.5')
        .send({ name: 'Reset Fan', email: 'resetfan@example.com', password: secretPass })
      assert.equal(signupAfterReset.status, 201)

      // Verify passwords never appeared in any logs.
      const combinedLogs = capturedLogs.join('\n')
      assert.ok(!combinedLogs.includes(secretPass))
      assert.ok(!combinedLogs.includes(wrongPass))
    } finally {
      console.log = origLog
      console.warn = origWarn
      console.error = origErr
    }
  })

  it('default signup limiter allows 30 different accounts quickly from one IP while keeping 5 per ip|email', async () => {
    const defaultAuth = createFakeAuthService()
    const defaultApp = createApp({ authService: defaultAuth.service })

    for (let i = 0; i < 30; i += 1) {
      const res = await request(defaultApp)
        .post('/api/auth/signup')
        .set('CF-Connecting-IP', '198.51.100.88')
        .send({ name: `Judge User ${i}`, email: `judge${i}@example.com`, password: 'JudgePassword#2026' })
      assert.equal(res.status, 201)
    }

    for (let i = 0; i < 5; i += 1) {
      const res = await request(defaultApp)
        .post('/api/auth/signup')
        .set('CF-Connecting-IP', '198.51.100.88')
        .send({ name: 'Judge Burst', email: 'burst@example.com', password: 'short' })
      assert.equal(res.status, 400)
    }
    const blockedSameEmail = await request(defaultApp)
      .post('/api/auth/signup')
      .set('CF-Connecting-IP', '198.51.100.88')
      .send({ name: 'Judge Burst', email: 'burst@example.com', password: 'JudgePassword#2026' })
    assert.equal(blockedSameEmail.status, 429)
    assert.ok(Number(blockedSameEmail.headers['retry-after']) >= 1)
  })
})
