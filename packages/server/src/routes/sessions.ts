import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import {
  createSession, getSession, listSessions, updateSession, deleteSession,
  getMessages, ensureSessionWorkspace,
  runDesignAgent, listDesignLibraries,
  readWorkspaceProjectName,
  type AgentHost,
  type AgentRunDoneResult,
} from '@design-agent/agent-core'
import {
  runningAgents, sseQueues, emitSSE,
  awaitInterruptRunningAgent, cleanupSessionStateAsync,
  admitPendingSteer, prependPendingSteer, peekPendingSteers, takeNextPendingSteer, clearPendingSteers,
  claimRunSlot, attachRunHandle, beginRunFinalization, releaseRunSlot,
  createPendingQuestion, answerPendingQuestion, getPendingQuestion,
} from '../agent-state.js'
import {
  listSessionsHealthy,
  getSessionHealthy,
  getSessionWithOccupancy,
  reconcileSession,
} from '../session-hygiene.js'
import {
  setBusy,
  markSuccess,
  markUserStop,
  markShutdown,
  markWatchdog,
  markToolLoop,
  markApiError,
  markAgentError,
  markStartFailed,
  markZombieHealed,
  setEndIntent,
  takeEndIntent,
  classifyAgentFailure,
  occupancyFromRuntime,
  syncSessionTitleFromWorkspace,
} from '../session-lifecycle.js'
import type { AskUserQuestionItem, SSEEvent, UserMessage } from '@design-agent/shared'
import { appError } from '@design-agent/shared'

export const router = Router()

// 会话最大数量限制（防止内存膨胀）
const MAX_SESSIONS = 50
// AskUserQuestion 默认超时（ms）— 给用户足够时间作答；超时 deny 而非空答案
const ASK_USER_TIMEOUT_MS = 600_000
// 中断等待超时（ms）
const INTERRUPT_TIMEOUT_MS = 10_000

// ===== 辅助函数 =====

/** 查找会话，不存在时返回 404；顺带愈合僵尸 running */
async function requireSession(req: { params: { id: string } }, res: import('express').Response) {
  const session = await getSessionHealthy(req.params.id)
  if (!session) {
    res.status(404).json({ error: appError('SESSION_NOT_FOUND') })
    return null
  }
  return session
}

// ===== Sessions =====

router.get('/sessions', async (_req, res) => {
  const sessions = await listSessionsHealthy()
  // 标题自愈：.design 的 config.projectName（Agent 策展）优于早期消息截断标题；
  // 仅在变化时写盘，历史会话随列表加载静默升级
  const healed = await Promise.all(sessions.map(async (s) => {
    if (!s.workspacePath) return s
    const name = readWorkspaceProjectName(s.workspacePath)
    if (!name || name === s.title) return s
    return (await updateSession(s.id, { title: name })) ?? s
  }))
  res.json(healed)
})

router.post('/sessions', async (req, res) => {
  if ((await listSessions()).length >= MAX_SESSIONS) {
    return res.status(429).json({ error: appError('VALIDATION', `会话数量已达上限 (${MAX_SESSIONS})，请先删除旧会话`) })
  }
  const title = (req.body?.title as string) || '新建设计'
  const session = await createSession(title)
  const wsPath = ensureSessionWorkspace(session.id)
  await updateSession(session.id, { workspacePath: wsPath })
  res.json({ ...session, workspacePath: wsPath })
})

router.get('/sessions/:id', async (req, res) => {
  const s = await getSessionWithOccupancy(req.params.id)
  if (!s) return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })
  res.json(s)
})

/** 更新会话元数据（designLibrary / designSkillId） */
router.patch('/sessions/:id', async (req, res) => {
  const session = await requireSession(req, res)
  if (!session) return

  const patch: { designLibrary?: string; designSkillId?: string } = {}
  if ('designLibrary' in (req.body ?? {})) {
    const v = req.body.designLibrary
    patch.designLibrary = typeof v === 'string' && v.trim() ? v.trim() : undefined
  }
  if ('designSkillId' in (req.body ?? {})) {
    const v = req.body.designSkillId
    patch.designSkillId = typeof v === 'string' && v.trim() ? v.trim() : undefined
  }

  const updated = await updateSession(session.id, patch)
  if (!updated) return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })
  res.json(updated)
})

router.delete('/sessions/:id', async (req, res) => {
  const sessionId = req.params.id
  const session = await requireSession(req, res)
  if (!session) return

  try {
    await cleanupSessionStateAsync(sessionId, INTERRUPT_TIMEOUT_MS)
    await deleteSession(sessionId)
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: appError('AGENT_FAILED', '停止运行后才能删除会话', (err as Error).message) })
  }
})

// ===== Messages =====

router.get('/sessions/:id/messages', async (req, res) => {
  if (!(await requireSession(req, res))) return
  res.json(await getMessages(req.params.id))
})

router.post('/sessions/:id/messages', async (req, res) => {
  const sessionId = req.params.id
  const session = await requireSession(req, res)
  if (!session) return

  const text = (req.body?.text as string || '').trim()
  if (!text) return res.status(400).json({ error: appError('VALIDATION', 'text is required') })

  await reconcileSession(session)
  const slot = claimRunSlot(sessionId)
  if (!slot) {
    return res.status(409).json({ error: appError('SESSION_BUSY') })
  }

  const designLibrary = req.body?.designLibrary as string | undefined
  const designSkillId = req.body?.designSkillId as string | undefined
  const assistantMsgId = randomUUID()
  const userMsgId = randomUUID()

  const userMessage: UserMessage = {
    id: userMsgId,
    sessionId,
    role: 'user',
    text,
    createdAt: Date.now(),
  }
  emitSSE(sessionId, { type: 'message.upsert', data: { message: userMessage } })

  const titleExtra: { title?: string; designLibrary?: string; designSkillId?: string } = {}
  if (session.title === '新建设计') {
    titleExtra.title = text.slice(0, 24) + (text.length > 24 ? '...' : '')
  }
  if (typeof designLibrary === 'string') {
    titleExtra.designLibrary = designLibrary.trim() || undefined
  }
  if (typeof designSkillId === 'string') {
    titleExtra.designSkillId = designSkillId.trim() || undefined
  }
  try {
    const busySession = await setBusy(sessionId, titleExtra)
    if (!busySession) throw new Error(`Session disappeared before agent start: ${sessionId}`)
    startAgentForSession({
      sessionId,
      runId: slot.runId,
      text,
      workspacePath: session.workspacePath || ensureSessionWorkspace(sessionId),
      designLibrary,
      designSkillId: titleExtra.designSkillId ?? session.designSkillId,
      assistantMsgId,
      claudeSessionId: session.claudeSessionId,
    })
  } catch (err) {
    releaseRunSlot(sessionId, slot.runId)
    throw err
  }

  res.json({ messageId: assistantMsgId, userMessageId: userMsgId })
})

// ===== Agent 启动 =====

interface StartAgentArgs {
  sessionId: string
  runId: string
  text: string
  workspacePath: string
  designLibrary?: string
  designSkillId?: string
  assistantMsgId: string
  claudeSessionId?: string
}

function createHttpAgentHost(sessionId: string): AgentHost {
  return {
    emit(event: SSEEvent) {
      emitSSE(sessionId, event)
    },
    waitForUserAnswers(questions: AskUserQuestionItem[]) {
      const pending = createPendingQuestion(sessionId, ASK_USER_TIMEOUT_MS, (reason) => {
        if (reason === 'timeout') {
          console.log(`[agent] AskUserQuestion timeout after ${ASK_USER_TIMEOUT_MS}ms`)
        }
        emitSSE(sessionId, {
          type: 'ask_user_question.closed',
          data: { reason },
        })
      }, questions)
      emitSSE(sessionId, { type: 'ask_user_question', data: { questions } })
      return pending
    },
  }
}

/**
 * 启动设计 Agent，经 AgentHost 推 SSE；消息权威源为 Claude transcript。
 *
 * 结束时若仍有 pendingSteers，则 FIFO 唤醒 successor（对标 OpenCode settle+pendingWake），
 * 不向用户报「队列已关闭」。
 */
function startAgentForSession(args: StartAgentArgs): void {
  const { sessionId, runId, text, workspacePath, designLibrary, designSkillId, assistantMsgId, claudeSessionId } = args

  let finalSummary = ''
  let terminalFailure: { message: string; code?: 'api_error' | 'agent_error' | 'tool_loop' } | null = null
  const baseHost = createHttpAgentHost(sessionId)
  const host: AgentHost = {
    waitForUserAnswers: (q) => baseHost.waitForUserAnswers(q),
    emit(event: SSEEvent) {
      if (event.type === 'error' && event.data.scope === 'run') {
        const detail = event.data.error.detail || event.data.error.message
        terminalFailure = {
          message: event.data.error.message || 'Agent 执行失败',
          code: event.data.error.code === 'AGENT_TOOL_LOOP'
            ? 'tool_loop'
            : /API Error|api_error|overloaded/i.test(detail || '')
              ? 'api_error'
              : 'agent_error',
        }
      }
      baseHost.emit(event)
    },
  }

  runDesignAgent({
    sessionId,
    userMessage: text,
    workspacePath,
    designLibrary,
    designSkillId,
    claudeSessionId,
    assistantMessageId: assistantMsgId,
    host,
    onDone: (result?: AgentRunDoneResult) => {
      const slot = runningAgents.get(sessionId)
      if (!slot || slot.runId !== runId || !beginRunFinalization(sessionId, runId)) return
      if (result?.summary) finalSummary = result.summary
      if (result?.failure?.kind === 'tool_loop') {
        terminalFailure = { message: result.failure.message, code: 'tool_loop' }
      }
      const wasStopped = slot.stopped
      const wasSuperseded = slot.superseded === true
      const intent = takeEndIntent(sessionId) ?? (wasStopped ? 'user_stop' : undefined)
      const stopped = intent === 'user_stop' || intent === 'shutdown' || wasStopped
      const failed = Boolean(terminalFailure) && !stopped
      const finishOutcome: 'ok' | 'aborted' | 'error' = stopped || wasSuperseded
        ? 'aborted'
        : failed
          ? 'error'
          : 'ok'
      const shouldContinue = !stopped
        && (finishOutcome === 'ok' || wasSuperseded)
        && peekPendingSteers(sessionId).length > 0

      void (async () => {
        try {
          if (intent === 'user_stop') {
            clearPendingSteers(sessionId)
            await markUserStop(sessionId, { assistantMsgId })
          } else if (intent === 'shutdown') {
            clearPendingSteers(sessionId)
            await markShutdown(sessionId, { assistantMsgId })
          } else if (wasSuperseded) {
            // Successor run keeps the durable session in running state.
          } else if (failed && terminalFailure) {
            clearPendingSteers(sessionId)
            const msg = terminalFailure.message
            if (terminalFailure.code === 'tool_loop') {
              await markToolLoop(sessionId, msg, { assistantMsgId })
            } else if (terminalFailure.code === 'api_error') {
              await markApiError(sessionId, msg, { assistantMsgId })
            } else {
              await markAgentError(sessionId, msg, { assistantMsgId })
            }
          } else if (!shouldContinue) {
            await markSuccess(sessionId, { assistantMsgId, summary: finalSummary })
          }

          void syncSessionTitleFromWorkspace(sessionId)
          emitSSE(sessionId, {
            type: 'turn.finish',
            data: {
              messageId: assistantMsgId,
              summary: wasSuperseded
                ? '已由新的用户指令接管'
                : finalSummary || (failed ? terminalFailure?.message : undefined),
              outcome: finishOutcome,
              ...(shouldContinue ? { continued: true as const } : {}),
            },
          })
        } finally {
          releaseRunSlot(sessionId, runId)
        }

        if (shouldContinue) await wakeNextPendingSteer(sessionId)
      })().catch((finalizeError) => {
        console.error(`[agent] failed to finalize run ${runId}:`, finalizeError)
      })
    },
    onError: (err: Error, skipSSE = false) => {
      const slot = runningAgents.get(sessionId)
      if (!slot || slot.runId !== runId || !beginRunFinalization(sessionId, runId)) return
      const wasStopped = slot.stopped
      const wasSuperseded = slot.superseded === true
      console.error(`[agent] error for session ${sessionId}:`, err.message)
      const intent = takeEndIntent(sessionId)
      const kind = classifyAgentFailure(err, {
        wasStopped: Boolean(wasStopped) || intent === 'user_stop',
        interruptReason: intent === 'shutdown'
          ? 'shutdown'
          : intent === 'user_stop' || wasStopped
            ? 'user'
            : null,
      })
      const aborted = wasSuperseded || kind === 'user_stop' || kind === 'shutdown'
      const shouldContinue = wasSuperseded && peekPendingSteers(sessionId).length > 0
      if (!wasSuperseded) clearPendingSteers(sessionId)

      void (async () => {
        try {
          if (wasSuperseded) {
            // Successor run keeps the durable session in running state.
          } else if (kind === 'user_stop') {
            await markUserStop(sessionId, { assistantMsgId, message: '已停止执行' })
          } else if (kind === 'shutdown') {
            await markShutdown(sessionId, { assistantMsgId })
          } else if (kind === 'watchdog') {
            await markWatchdog(sessionId, err.message, { assistantMsgId })
          } else if (kind === 'api_error') {
            await markApiError(sessionId, err.message, { assistantMsgId })
          } else {
            await markAgentError(sessionId, err.message, { assistantMsgId })
          }

          if (!skipSSE && !aborted) {
            const code = kind === 'watchdog' ? 'AGENT_WATCHDOG' : 'AGENT_FAILED'
            emitSSE(sessionId, {
              type: 'error',
              data: { scope: 'run', error: appError(code, undefined, err.message) },
            })
          }
          emitSSE(sessionId, {
            type: 'turn.finish',
            data: {
              messageId: assistantMsgId,
              summary: wasSuperseded ? '已由新的用户指令接管' : err.message,
              outcome: aborted ? 'aborted' : 'error',
              ...(shouldContinue ? { continued: true as const } : {}),
            },
          })
        } finally {
          releaseRunSlot(sessionId, runId)
        }

        if (shouldContinue) await wakeNextPendingSteer(sessionId)
      })().catch((finalizeError) => {
        console.error(`[agent] failed to finalize error run ${runId}:`, finalizeError)
      })
    },
  }).then((handle) => {
    attachRunHandle(sessionId, runId, handle)
  }).catch((err) => {
    if (!beginRunFinalization(sessionId, runId)) return
    console.error(`[agent] failed to start for session ${sessionId}:`, err.message)
    clearPendingSteers(sessionId)
    void (async () => {
      try {
        await markStartFailed(sessionId, err.message)
        emitSSE(sessionId, {
          type: 'error',
          data: { scope: 'run', error: appError('AGENT_FAILED', 'Agent 启动失败', err.message) },
        })
        emitSSE(sessionId, {
          type: 'turn.finish',
          data: { messageId: assistantMsgId, summary: err.message, outcome: 'error' },
        })
      } finally {
        releaseRunSlot(sessionId, runId)
      }
    })().catch((finalizeError) => {
      console.error(`[agent] failed to finalize start error for session ${sessionId}:`, finalizeError)
    })
  })
}

/**
 * 从 pendingSteers FIFO 取出下一条，晋升为正式 turn（resume 同一 claudeSessionId）。
 */
async function wakeNextPendingSteer(sessionId: string): Promise<void> {
  const slot = claimRunSlot(sessionId)
  if (!slot) return
  const next = takeNextPendingSteer(sessionId)
  if (!next) {
    releaseRunSlot(sessionId, slot.runId)
    return
  }

  const session = await getSession(sessionId)
  if (!session) {
    clearPendingSteers(sessionId)
    releaseRunSlot(sessionId, slot.runId)
    return
  }

  // 晋升：排队气泡变为已进入会话
  emitSSE(sessionId, {
    type: 'message.upsert',
    data: {
      message: {
        id: next.id,
        sessionId,
        role: 'user',
        text: next.text,
        createdAt: Date.now(),
        delivery: 'accepted',
      },
    },
  })

  const assistantMsgId = randomUUID()
  try {
    const busySession = await setBusy(sessionId)
    if (!busySession) throw new Error(`Session disappeared before queued turn start: ${sessionId}`)
    console.log(`[agent] waking pending steer for session ${sessionId}: ${next.text.slice(0, 50)}...`)
    startAgentForSession({
      sessionId,
      runId: slot.runId,
      text: next.text,
      workspacePath: session.workspacePath || ensureSessionWorkspace(sessionId),
      designLibrary: session.designLibrary,
      designSkillId: session.designSkillId,
      assistantMsgId,
      claudeSessionId: session.claudeSessionId,
    })
  } catch (err) {
    prependPendingSteer(sessionId, next)
    releaseRunSlot(sessionId, slot.runId)
    await markStartFailed(sessionId, (err as Error).message)
    console.error(`[agent] failed to wake pending steer for session ${sessionId}:`, err)
    emitSSE(sessionId, {
      type: 'error',
      data: { scope: 'run', error: appError('AGENT_FAILED', '排队指令启动失败', (err as Error).message) },
    })
    emitSSE(sessionId, {
      type: 'turn.finish',
      data: { messageId: assistantMsgId, summary: (err as Error).message, outcome: 'error' },
    })
  }
}

// ===== Steer（运行中注入 / 排队接纳）=====
//
// 同一个 SDK query 内注入 priority:now 会中断模型轮次，却可能关闭权限控制通道。
// 因此 steer 始终进入 pending FIFO，并把当前 run 标记为 superseded 后干净中断；
// successor 使用同一 claudeSessionId resume，避免旧 run 的权限请求污染新指令。

router.post('/sessions/:id/steer', async (req, res) => {
  const sessionId = req.params.id
  const text = (req.body?.text as string)?.trim()
  if (!text) return res.status(400).json({ error: appError('VALIDATION', 'text is required') })

  const session = await requireSession(req, res)
  if (!session) return

  const running = runningAgents.get(sessionId)
  if (running?.stopped || (running?.status === 'stopping' && !running.superseded)) {
    return res.status(409).json({
      error: appError('SESSION_BUSY', '正在停止，无法追加指令'),
    })
  }

  const userMessageId = randomUUID()
  const userMessage: UserMessage = {
    id: userMessageId,
    sessionId,
    role: 'user',
    text,
    createdAt: Date.now(),
    delivery: 'queued',
  }

  admitPendingSteer(sessionId, { id: userMessageId, text })
  emitSSE(sessionId, { type: 'message.upsert', data: { message: userMessage } })
  console.log(`[agent] steer admitted to successor queue for session ${sessionId}: ${text.slice(0, 50)}...`)

  if (!running || running.status === 'done') {
    void wakeNextPendingSteer(sessionId)
  } else if (
    !running.superseded
    && (running.status === 'starting' || running.status === 'running')
  ) {
    void awaitInterruptRunningAgent(sessionId, 'superseded', INTERRUPT_TIMEOUT_MS).catch((err) => {
      console.error(`[agent] failed to supersede run for session ${sessionId}:`, (err as Error).message)
      emitSSE(sessionId, {
        type: 'error',
        data: {
          scope: 'run',
          error: appError(
            'AGENT_FAILED',
            '追加指令已排队，但当前任务未能及时停止',
            (err as Error).message,
          ),
        },
      })
    })
  } else {
    // finalizing 或已经 superseded 时，onDone 通常会负责 wake；额外等待 finished
    // 覆盖“finalizer 已计算 shouldContinue 后才到达 steer”的窄竞态。
    void running.finished.then(() => wakeNextPendingSteer(sessionId)).catch((err) => {
      console.error(`[agent] failed to wake steer after finalization for ${sessionId}:`, err)
    })
  }

  res.json({ ok: true, messageId: userMessageId, pending: true })
})

// ===== 停止 agent =====

router.post('/sessions/:id/stop', async (req, res) => {
  const sessionId = req.params.id
  const running = runningAgents.get(sessionId)
  if (!running) {
    clearPendingSteers(sessionId)
    // 进程热重启后内存中无 agent，但 meta 可能仍卡在 running —— 允许清理以便续跑
    const session = await getSession(sessionId)
    if (session?.status === 'running') {
      await markZombieHealed(sessionId)
      return res.json({ ok: true, recovered: true })
    }
    return res.status(404).json({ error: appError('NOT_FOUND', 'No running agent') })
  }
  // 标记为用户主动停止（onDone 据此设置 user_stop，不当 error）
  setEndIntent(sessionId, 'user_stop')
  clearPendingSteers(sessionId)
  try {
    // 等待 SDK 真正停止与资源清理完成（参考 opencode RunCoordinator.interrupt）
    await awaitInterruptRunningAgent(sessionId, 'user', INTERRUPT_TIMEOUT_MS)
    res.json({ ok: true })
  } catch (e) {
    console.error(`[agent] stop await failed for session ${sessionId}:`, (e as Error).message)
    res.status(500).json({ error: appError('AGENT_FAILED', '停止超时，请稍后重试') })
  }
})

// ===== 提交 AskUserQuestion 答案 =====

router.post('/sessions/:id/answer', (req, res) => {
  const sessionId = req.params.id
  const { answers } = req.body as { answers?: string[] }
  if (!Array.isArray(answers)) {
    return res.status(400).json({ error: appError('VALIDATION', 'answers 必须是数组') })
  }
  if (!answerPendingQuestion(sessionId, answers)) {
    return res.status(404).json({ error: appError('NOT_FOUND', '没有待回答的问题') })
  }
  res.json({ ok: true })
})

// ===== SSE 事件流 =====

router.get('/sessions/:id/events', async (req, res) => {
  const sessionId = req.params.id
  if (!(await requireSession(req, res))) return

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  })

  // 发送初始心跳 + 占用快照（重连对账）
  writeSSE(res, 'heartbeat', { ts: Date.now() })
  void getSession(sessionId).then((session) => {
    if (!session) return
    writeSSE(res, 'session_status', {
      occupancy: occupancyFromRuntime(sessionId),
      session,
    })
    const questions = getPendingQuestion(sessionId)
    if (questions) writeSSE(res, 'ask_user_question', { questions })
  })

  // 注册回调
  const cb = (event: SSEEvent) => {
    try {
      writeSSE(res, event.type, event.data)
    } catch (e) {
      console.error('[sse] write error:', e)
    }
  }

  if (!sseQueues.has(sessionId)) {
    sseQueues.set(sessionId, [])
  }
  sseQueues.get(sessionId)!.push(cb)

  // 心跳定时器
  const heartbeat = setInterval(() => {
    try {
      writeSSE(res, 'heartbeat', { ts: Date.now() })
    } catch {
      // 心跳失败不阻塞
    }
  }, 5000)

  // 客户端断开
  req.on('close', () => {
    clearInterval(heartbeat)
    const queue = sseQueues.get(sessionId)
    if (queue) {
      const idx = queue.indexOf(cb)
      if (idx >= 0) queue.splice(idx, 1)
    }
  })
})

/** 向 SSE 响应写入一个事件块 */
function writeSSE(res: import('express').Response, eventType: string, data: unknown): void {
  res.write(`event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`)
}

// ===== Design Libraries（与 sessions 共用 router，但语义独立） =====

router.get('/design-libraries', (_req, res) => {
  res.json(listDesignLibraries())
})
