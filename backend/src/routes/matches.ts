import { Router, type Request, type Response } from 'express'
import { createRequireAuth, requireRole } from '../middleware/auth.js'
import type { AuthService } from '../types.js'

export function createMatchesRouter(authService: AuthService): Router {
  const router = Router()
  const requireAuth = createRequireAuth(authService)

  router.post('/:id/simulate', requireAuth, requireRole('admin'), (req: Request, res: Response): void => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const action = body.action

    if (action !== undefined && action !== 'start' && action !== 'stop') {
      res.status(400).json({ error: "If provided, action must be 'start' or 'stop'." })
      return
    }

    res.status(200).json({
      status: 'placeholder',
      matchId: req.params.id,
      action: action ?? null,
      message: 'Simulation is not implemented yet (Phase 1 placeholder).',
    })
  })

  return router
}
