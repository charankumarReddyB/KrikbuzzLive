import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import request from 'supertest'
import { createApp } from '../app.js'
import { createRequireAuth, requireRole } from '../middleware/auth.js'
import { AppError, type AuthService, type AuthUser, type LoginInput, type SignupInput } from '../types.js'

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
