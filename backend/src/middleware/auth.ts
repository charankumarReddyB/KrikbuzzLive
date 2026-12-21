import type { NextFunction, Request, RequestHandler, Response } from 'express'
import type { AuthService, Role } from '../types.js'

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i

export function createRequireAuth(authService: AuthService): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.headers.authorization
      const match = typeof header === 'string' ? BEARER_PATTERN.exec(header.trim()) : null
      if (!match) {
        res.status(401).json({ error: 'Missing or invalid Authorization header.' })
        return
      }

      const user = await authService.verifyToken(match[1])
      if (!user) {
        res.status(401).json({ error: 'Invalid or expired token.' })
        return
      }

      req.user = user
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function createOptionalAuth(authService: AuthService): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.headers.authorization
      const match = typeof header === 'string' ? BEARER_PATTERN.exec(header.trim()) : null
      if (match) {
        const user = await authService.verifyToken(match[1])
        if (user) {
          req.user = user
        }
      }
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function requireRole(...allowedRoles: Role[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' })
      return
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: 'Admin access required.' })
      return
    }

    next()
  }
}
