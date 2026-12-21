import { Router, type NextFunction, type Request, type Response } from 'express'
import type { AuthService } from '../types.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function createAuthRouter(authService: AuthService): Router {
  const router = Router()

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

  return router
}
