import { Router, type NextFunction, type Request, type Response } from 'express'
import { createRequireAuth } from '../middleware/auth.js'
import { validateRequestOrigin } from '../origins.js'
import type { AuthService } from '../types.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function createAuthRouter(authService: AuthService, allowedOrigins: readonly string[] = []): Router {
  const router = Router()
  const requireAuth = createRequireAuth(authService)

  router.get('/me', requireAuth, (req: Request, res: Response): void => {
    res.status(200).json({ user: req.user })
  })

  router.post('/signup', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>
      const name = readString(body.name).trim()
      const email = readString(body.email).trim().toLowerCase()
      const password = readString(body.password)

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
      const body = (req.body ?? {}) as Record<string, unknown>
      const email = readString(body.email).trim().toLowerCase()
      const password = readString(body.password)

      if (!EMAIL_PATTERN.test(email) || !password) {
        res.status(400).json({ error: 'Please provide a valid email and password.' })
        return
      }

      const result = await authService.login({ email, password })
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
