import { Router, type Response } from 'express'
import {
  CanvasHistoryStateSchema,
  CanvasHistoryRequestSchema,
  CanvasMutationRequestSchema,
  appError,
} from '@design-agent/shared'
import { CanvasOperationConflictError } from '../canvas-operations.js'
import { eventHub, runtimeStore } from '../runtime-context.js'
import { asyncRoute } from './async-route.js'

export const router = Router()

router.get('/sessions/:id/canvas/history', (req, res) => {
  const sessionId = pathParam(req.params.id)
  if (!runtimeStore.getSession(sessionId)) return sessionNotFound(res)
  res.json(CanvasHistoryStateSchema.parse(runtimeStore.canvasHistoryState(sessionId)))
})

router.post('/sessions/:id/canvas/operations', asyncRoute(async (req, res) => {
  const sessionId = pathParam(req.params.id)
  if (!runtimeStore.getSession(sessionId)) return sessionNotFound(res)
  const parsed = CanvasMutationRequestSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: appError('VALIDATION', '画布操作格式无效') })
  }
  try {
    const result = runtimeStore.applyCanvasMutation(
      sessionId,
      parsed.data.requestId,
      parsed.data.command,
    )
    eventHub.notify(sessionId)
    res.json(result)
  } catch (error) {
    if (!(error instanceof CanvasOperationConflictError)) throw error
    res.status(409).json({ error: appError('VALIDATION', error.message) })
  }
}))

router.post('/sessions/:id/canvas/history', asyncRoute(async (req, res) => {
  const sessionId = pathParam(req.params.id)
  if (!runtimeStore.getSession(sessionId)) return sessionNotFound(res)
  const parsed = CanvasHistoryRequestSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: appError('VALIDATION', '画布历史操作格式无效') })
  }
  try {
    const result = runtimeStore.applyCanvasHistory(
      sessionId,
      parsed.data.requestId,
      parsed.data.action,
    )
    eventHub.notify(sessionId)
    res.json(result)
  } catch (error) {
    if (!(error instanceof CanvasOperationConflictError)) throw error
    res.status(409).json({ error: appError('VALIDATION', error.message) })
  }
}))

function sessionNotFound(res: Response) {
  return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })
}

function pathParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] ?? '' : value
}
