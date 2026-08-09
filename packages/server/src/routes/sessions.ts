import { Router, type Response } from 'express'
import { z } from 'zod'
import {
  listDesignLibraries,
  listDesignSkills,
} from '@design-agent/agent-core'
import {
  TurnIntentSchema,
  RUNTIME_PROTOCOL_LIMITS,
  QuestionAnswerSubmissionSchema,
  SubmitTurnResponseSchema,
  appError,
  type RuntimeStreamFrame,
} from '@design-agent/shared'
import { eventHub, runCoordinator, runtimeStore, sessionService } from '../runtime-context.js'
import { runtimeConfig } from '../runtime-config.js'
import { RuntimeAdmissionError } from '../runtime-store.js'
import { projectRuntimeAdmissionError } from '../runtime-admission-error.js'
import { asyncRoute } from './async-route.js'
import { shouldSupersedeActiveTurn } from '../turn-scheduling-policy.js'

export const router = Router()

const SubmitTurnSchema = z.object({
  requestId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.requestIdCharacters),
  intent: TurnIntentSchema,
}).strict()

const CreateSessionSchema = z.object({
  title: z.string().trim().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.sessionTitleCharacters)
    .optional(),
}).strict()

const UpdateSessionSchema = z.object({
  designLibrary: z.string().trim().min(1).nullable().optional(),
  designSkillId: z.string().trim().min(1).nullable().optional(),
}).strict()

const CloseQuestionSchema = z.object({}).strict()

router.get('/sessions', (_req, res) => {
  res.json(runtimeStore.listSessions())
})

router.post('/sessions', asyncRoute(async (req, res) => {
  if (runtimeStore.listSessions().length >= runtimeConfig.maxSessions) {
    return res.status(429).json({
      error: appError('VALIDATION', `会话数量已达上限 (${runtimeConfig.maxSessions})`),
    })
  }
  const parsed = CreateSessionSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    return res.status(400).json({ error: appError('VALIDATION', '会话标题无效') })
  }
  res.json(await sessionService.create(parsed.data.title))
}))

router.get('/sessions/:id', (req, res) => {
  const session = runtimeStore.getSession(req.params.id)
  if (!session) return sessionNotFound(res)
  res.json(session)
})

router.patch('/sessions/:id', (req, res) => {
  const session = runtimeStore.getSession(req.params.id)
  if (!session) return sessionNotFound(res)

  const parsed = UpdateSessionSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    return res.status(400).json({ error: appError('VALIDATION', '会话设置无效') })
  }
  const patch: { designLibrary?: string | null; designSkillId?: string | null } = {}
  if (parsed.data.designLibrary !== undefined) {
    const value = parsed.data.designLibrary
    if (value !== null && !isKnownDesignLibrary(value)) {
      return res.status(400).json({ error: appError('VALIDATION', '未知的设计系统') })
    }
    patch.designLibrary = value
  }
  if (parsed.data.designSkillId !== undefined) {
    const value = parsed.data.designSkillId
    if (value !== null && !isKnownDesignSkill(value)) {
      return res.status(400).json({ error: appError('VALIDATION', '未知的 Design Skill') })
    }
    patch.designSkillId = value
  }
  res.json(runtimeStore.updateSession(session.id, patch))
})

router.delete('/sessions/:id', asyncRoute(async (req, res) => {
  const sessionId = pathParam(req.params.id)
  const session = runtimeStore.getSession(sessionId)
  if (!session) return sessionNotFound(res)
  const active = runtimeStore.activeTurn(sessionId)
  if (active || runCoordinator.hasActiveRun(sessionId)) {
    return res.status(409).json({ error: appError('SESSION_BUSY', '停止当前回合后才能删除会话') })
  }
  await sessionService.delete(sessionId)
  res.json({ ok: true })
}))

router.get('/sessions/:id/bootstrap', (req, res) => {
  if (!runtimeStore.getSession(req.params.id)) return sessionNotFound(res)
  res.json(runtimeStore.bootstrap(req.params.id))
})

router.post('/sessions/:id/turns', (req, res) => {
  const session = runtimeStore.getSession(req.params.id)
  if (!session) return sessionNotFound(res)
  const parsed = SubmitTurnSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({
      error: appError('VALIDATION', '无效的回合请求'),
    })
  }
  if (!validIntentResources(parsed.data.intent)) {
    return res.status(400).json({
      error: appError('VALIDATION', '回合引用了未知的 Skill 或设计系统'),
    })
  }

  const activeBefore = runtimeStore.activeTurn(session.id)
  let result
  try {
    result = runCoordinator.submit({
      sessionId: session.id,
      requestId: parsed.data.requestId,
      intent: parsed.data.intent,
    })
  } catch (error) {
    if (!(error instanceof RuntimeAdmissionError)) throw error
    const failure = projectRuntimeAdmissionError(error)
    return res.status(failure.status).json({ error: failure.body })
  }
  if (result.admitted && activeBefore && shouldSupersedeActiveTurn(parsed.data.intent)) {
    void runCoordinator.supersede(session.id).catch((error) => {
      console.error(`[coordinator] failed to supersede ${activeBefore.id}:`, error)
    })
  }
  const publicTurn = runtimeStore.getPublicTurn(result.turn.id)
  if (!publicTurn) throw new Error(`Admitted turn is missing: ${result.turn.id}`)
  res.status(result.admitted ? 202 : 200).json(SubmitTurnResponseSchema.parse({
    turn: publicTurn,
    admitted: result.admitted,
    session: runtimeStore.requireSession(session.id),
  }))
})

router.post('/sessions/:id/turns/:turnId/stop', asyncRoute(async (req, res) => {
  const sessionId = pathParam(req.params.id)
  const turnId = pathParam(req.params.turnId)
  if (!runtimeStore.getSession(sessionId)) return sessionNotFound(res)
  try {
    if (!(await runCoordinator.stop(sessionId, turnId))) {
      return res.status(409).json({ error: appError('NOT_FOUND', '该回合已不再运行') })
    }
    res.json({ ok: true })
  } catch (error) {
    console.error(`[coordinator] failed to stop turn ${turnId} in session ${sessionId}:`, error)
    res.status(500).json({
      error: appError('AGENT_FAILED', '当前回合尚未安全停止，请重试'),
    })
  }
}))

router.post('/sessions/:id/questions/:questionId/answer', (req, res) => {
  if (!runtimeStore.getSession(req.params.id)) return sessionNotFound(res)
  const parsed = QuestionAnswerSubmissionSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: appError('VALIDATION', '回答格式无效') })
  }
  const accepted = runCoordinator.answerQuestion({
    sessionId: req.params.id,
    questionId: req.params.questionId,
    answers: parsed.data.answers,
  })
  if (!accepted) {
    return res.status(409).json({
      error: appError('QUESTION_STALE'),
    })
  }
  res.json({ ok: true })
})

router.post('/sessions/:id/questions/:questionId/cancel', asyncRoute(async (req, res) => {
  const sessionId = pathParam(req.params.id)
  const questionId = pathParam(req.params.questionId)
  if (!runtimeStore.getSession(sessionId)) return sessionNotFound(res)
  const parsed = CloseQuestionSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    return res.status(400).json({ error: appError('VALIDATION', '取消问题的格式无效') })
  }
  let cancelled: boolean
  try {
    cancelled = await runCoordinator.cancelQuestion({
      sessionId,
      questionId,
    })
  } catch (error) {
    console.error(
      `[coordinator] failed to stop session ${sessionId} after cancelling question ${questionId}:`,
      error,
    )
    return res.status(500).json({
      error: appError('AGENT_FAILED', '问题已取消，但当前回合尚未安全停止，请重试停止回合'),
    })
  }
  if (!cancelled) {
    return res.status(409).json({ error: appError('QUESTION_STALE') })
  }
  res.json({ ok: true })
}))

router.get('/sessions/:id/events', (req, res) => {
  const sessionId = req.params.id
  if (!runtimeStore.getSession(sessionId)) return sessionNotFound(res)
  const after = eventCursor(req.query.after, req.get('Last-Event-ID'))
  let cursor = after ?? runtimeStore.bootstrap(sessionId).cursor
  let draining = false

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()

  if (after === null) {
    writeRuntimeFrame(res, {
      type: 'stream.reset',
      data: { reason: 'invalid_cursor', cursor },
      sessionId,
      occurredAt: Date.now(),
    })
    return res.end()
  }
  const cursorStatus = runtimeStore.eventCursorStatus(sessionId, cursor)
  if (!cursorStatus.replayable) {
    writeRuntimeFrame(res, {
      type: 'stream.reset',
      data: { reason: cursorStatus.reason, cursor: cursorStatus.cursor },
      sessionId,
      occurredAt: Date.now(),
    })
    return res.end()
  }

  const drain = () => {
    if (draining || res.writableEnded) return
    draining = true
    try {
      while (!res.writableEnded) {
        const events = runtimeStore.eventsAfter(
          sessionId,
          cursor,
          runtimeConfig.eventReplayLimit,
        )
        for (const event of events) {
          writeRuntimeFrame(res, event)
          cursor = event.seq
        }
        if (events.length < runtimeConfig.eventReplayLimit) break
      }
    } finally {
      draining = false
    }
  }

  const unsubscribe = eventHub.subscribe(sessionId, {
    notify: drain,
    close: () => res.end(),
  })
  drain()
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(`: heartbeat ${Date.now()}\n\n`)
  }, runtimeConfig.heartbeatMs)
  req.on('close', () => {
    clearInterval(heartbeat)
    unsubscribe()
  })
})

router.get('/design-libraries', (_req, res) => {
  res.json(listDesignLibraries())
})

function validIntentResources(intent: z.infer<typeof TurnIntentSchema>): boolean {
  if (intent.type !== 'prompt' || intent.task.kind !== 'design') return true
  return isKnownDesignSkill(intent.task.skillId)
    && (!intent.task.designLibraryId || isKnownDesignLibrary(intent.task.designLibraryId))
}

function isKnownDesignSkill(value: unknown): value is string {
  return typeof value === 'string' && listDesignSkills().some((skill) => skill.id === value)
}

function isKnownDesignLibrary(value: unknown): value is string {
  return typeof value === 'string' && listDesignLibraries().some((library) => library.id === value)
}

function eventCursor(query: unknown, header: string | undefined): number | null | undefined {
  if (query === undefined && header === undefined) return undefined
  const value = query === undefined ? header : query
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

function writeRuntimeFrame(res: Response, frame: RuntimeStreamFrame): void {
  const wireType = frame.type === 'error' ? 'runtime.error' : frame.type
  const cursor = frame.type === 'stream.reset' ? frame.data.cursor : frame.seq
  res.write(`id: ${cursor}\nevent: ${wireType}\ndata: ${JSON.stringify(frame)}\n\n`)
}

function sessionNotFound(res: Response) {
  return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })
}

function pathParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] ?? '' : value
}
