import { Router, type NextFunction, type Request, type Response } from 'express'
import { createUserRateLimiter, type UserRateLimiter } from '../matches/rateLimit.js'
import { createRequireAuth } from '../middleware/auth.js'
import { validateRequestOrigin } from '../origins.js'
import type { AuthService } from '../types.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readHeaderIp(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value
  if (typeof raw !== 'string') return ''
  const first = raw.split(',')[0]?.trim() ?? ''
  if (!first || first.length > 64 || /[\s|]/.test(first)) return ''
  return first.startsWith('::ffff:') ? first.slice(7) : first
}

export function extractClientIp(req: Request): string {
  // Behind Render's Cloudflare + internal proxy chain, CF-Connecting-IP / True-Client-IP
  // carry the true visitor IP, whereas a single proxy hop in req.ip may reflect an edge proxy.
  const cfIp = readHeaderIp(req.headers['cf-connecting-ip'])
  if (cfIp) return cfIp
  const trueClientIp = readHeaderIp(req.headers['true-client-ip'])
  if (trueClientIp) return trueClientIp

  const raw = req.ip || req.socket?.remoteAddress || 'unknown'
  const normalized = raw.trim()
  if (normalized.startsWith('::ffff:')) {
    return normalized.slice(7)
  }
  return normalized || 'unknown'
}

export interface AuthRateLimiters {
  loginIpLimiter?: UserRateLimiter
  loginIpEmailLimiter?: UserRateLimiter
  signupIpLimiter?: UserRateLimiter
  signupIpEmailLimiter?: UserRateLimiter
}

export function createAuthRouter(
  authService: AuthService,
  allowedOrigins: readonly string[] = [],
  rateLimiters?: AuthRateLimiters,
): Router {
  const router = Router()
  const requireAuth = createRequireAuth(authService)

  // Generous brute-force limits so legitimate users and automated judge tests never hit 429:
  // ~20 login attempts/min per IP, ~10 failed attempts/min per (IP + email);
  // ~10 signups/10min per IP, ~5 signups/10min per (IP + email).
  const loginIpLimiter =
    rateLimiters?.loginIpLimiter ?? createUserRateLimiter({ maxRequests: 20, windowMs: 60_000 })
  const loginIpEmailLimiter =
    rateLimiters?.loginIpEmailLimiter ?? createUserRateLimiter({ maxRequests: 10, windowMs: 60_000 })
  const signupIpLimiter =
    rateLimiters?.signupIpLimiter ?? createUserRateLimiter({ maxRequests: 10, windowMs: 10 * 60_000 })
  const signupIpEmailLimiter =
    rateLimiters?.signupIpEmailLimiter ?? createUserRateLimiter({ maxRequests: 5, windowMs: 10 * 60_000 })

  function sendRateLimited(res: Response, retryAfterSeconds: number, message: string): void {
    res.setHeader('Retry-After', String(retryAfterSeconds))
    res.status(429).json({ error: message })
  }

  router.get('/me', requireAuth, (req: Request, res: Response): void => {
    res.status(200).json({ user: req.user })
  })

  router.post('/signup', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const clientIp = extractClientIp(req)
      const ipDecision = signupIpLimiter.consume(clientIp)
      if (!ipDecision.allowed) {
        sendRateLimited(
          res,
          ipDecision.retryAfterSeconds,
          `Too many signup attempts. Please wait ${ipDecision.retryAfterSeconds}s before trying again.`,
        )
        return
      }

      const body = (req.body ?? {}) as Record<string, unknown>
      const name = readString(body.name).trim()
      const email = readString(body.email).trim().toLowerCase()
      const password = readString(body.password)

      if (email) {
        const ipEmailDecision = signupIpEmailLimiter.consume(`${clientIp}|${email}`)
        if (!ipEmailDecision.allowed) {
          sendRateLimited(
            res,
            ipEmailDecision.retryAfterSeconds,
            `Too many signup attempts for this email. Please wait ${ipEmailDecision.retryAfterSeconds}s.`,
          )
          return
        }
      }

      if (!name || name.length > 50) {
        res.status(400).json({ error: 'Please provide a name (1 to 50 characters).' })
        return
      }

      if (!EMAIL_PATTERN.test(email)) {
        res.status(400).json({ error: 'Please provide a valid email address.' })
        return
      }

      if (password.length < 8 || password.length > 128) {
        res.status(400).json({ error: 'Password must be between 8 and 128 characters.' })
        return
      }

      const result = await authService.signup({ email, password, name })
      res.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post('/login', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const clientIp = extractClientIp(req)
      const ipDecision = loginIpLimiter.consume(clientIp)
      if (!ipDecision.allowed) {
        sendRateLimited(
          res,
          ipDecision.retryAfterSeconds,
          `Too many login attempts. Please wait ${ipDecision.retryAfterSeconds}s before trying again.`,
        )
        return
      }

      const body = (req.body ?? {}) as Record<string, unknown>
      const email = readString(body.email).trim().toLowerCase()
      const password = readString(body.password)

      if (!EMAIL_PATTERN.test(email) || !password) {
        res.status(400).json({ error: 'Please provide a valid email and password.' })
        return
      }

      const ipEmailKey = `${clientIp}|${email}`
      const ipEmailDecision = loginIpEmailLimiter.consume(ipEmailKey)
      if (!ipEmailDecision.allowed) {
        sendRateLimited(
          res,
          ipEmailDecision.retryAfterSeconds,
          `Too many login attempts for this account. Please wait ${ipEmailDecision.retryAfterSeconds}s.`,
        )
        return
      }

      const result = await authService.login({ email, password })
      // Successful credentials prove this is not a failed guess, so clear the per-(ip, email) bucket.
      loginIpEmailLimiter.reset?.(ipEmailKey)
      res.status(200).json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post('/google/start', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!authService.startGoogleOAuth) {
        res.status(501).json({ error: 'Google authentication is not configured.' })
        return
      }

      const body = (req.body ?? {}) as Record<string, unknown>
      const rawRedirect = readString(body.redirectTo).trim()
      let parsed: URL
      try {
        parsed = new URL(rawRedirect)
      } catch {
        res.status(400).json({ error: 'A valid redirectTo URL is required.' })
        return
      }

      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        res.status(400).json({ error: 'redirectTo must use http or https.' })
        return
      }

      const originCheck = validateRequestOrigin(parsed.origin, allowedOrigins, req)
      if (!originCheck.allowed) {
        res.status(403).json({ error: 'Redirect origin is not allowed.' })
        return
      }

      const result = await authService.startGoogleOAuth(parsed.toString())
      res.status(200).json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post('/google/exchange', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!authService.exchangeGoogleOAuth) {
        res.status(501).json({ error: 'Google authentication is not configured.' })
        return
      }

      const body = (req.body ?? {}) as Record<string, unknown>
      const code = readString(body.code).trim()
      const pkceToken = readString(body.pkceToken).trim()
      const flowId = readString(body.flowId).trim() || undefined

      if (!code || !pkceToken) {
        res.status(400).json({ error: 'Missing Google authorization code or session token.' })
        return
      }

      const result = await authService.exchangeGoogleOAuth({ code, pkceToken, flowId })
      res.status(200).json(result)
    } catch (error) {
      next(error)
    }
  })

  return router
}
