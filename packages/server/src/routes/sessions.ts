import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import {
  createSession, getSession, listSessions, updateSession, deleteSession,
  getMessages, ensureSessionWorkspace,
  runDesignAgent, listDesignLibraries,
  createSteerUserMessage,
  readWorkspaceProjectName,
  type AgentHost,
  type AgentRunDoneResult,
} from '@design-agent/agent-core'
import {
  runningAgents, pendingQuestions, answerQueues, sseQueues, emitSSE,
  awaitInterruptRunningAgent, cleanupSessionState,
  admitPendingSteer, peekPendingSteers, takeNextPendingSteer, clearPendingSteers,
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

  cleanupSessionState(sessionId)
  await deleteSession(sessionId)
  res.json({ ok: true })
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

  const live = await reconcileSession(session)
  if (live.status === 'running' && runningAgents.has(sessionId)) {
    return res.status(409).json({ error: appError('SESSION_BUSY') })
  }

  if (runningAgents.has(sessionId)) {
    setEndIntent(sessionId, 'user_stop')
    await awaitInterruptRunningAgent(sessionId, 'user', INTERRUPT_TIMEOUT_MS)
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
  await setBusy(sessionId, titleExtra)

  startAgentForSession({
    sessionId,
    text,
    workspacePath: session.workspacePath || ensureSessionWorkspace(sessionId),
    designLibrary,
    designSkillId: titleExtra.designSkillId ?? session.designSkillId,
    assistantMsgId,
    claudeSessionId: session.claudeSessionId,
  })

  res.json({ messageId: assistantMsgId, userMessageId: userMsgId })
})

// ===== Agent 启动 =====

interface StartAgentArgs {
  sessionId: string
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
      emitSSE(sessionId, { type: 'ask_user_question', data: { questions } })
      return new Promise<string[]>((resolve, reject) => {
        pendingQuestions.set(sessionId, { resolve, reject })
        setTimeout(() => {
          const pending = pendingQuestions.get(sessionId)
          if (!pending || pending.resolve !== resolve) return
          pendingQuestions.delete(sessionId)
          console.log(`[agent] AskUserQuestion timeout after ${ASK_USER_TIMEOUT_MS}ms`)
          reject(new Error('AskUserQuestion timed out waiting for user answers'))
        }, ASK_USER_TIMEOUT_MS)
      })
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
  const { sessionId, text, workspacePath, designLibrary, designSkillId, assistantMsgId, claudeSessionId } = args

  let finalSummary = ''
  let terminalFailure: { message: string; code?: string } | null = null
  const baseHost = createHttpAgentHost(sessionId)
  const host: AgentHost = {
    waitForUserAnswers: (q) => baseHost.waitForUserAnswers(q),
    emit(event: SSEEvent) {
      if (event.type === 'error' && !event.data.toolUseId) {
        const detail = event.data.error.detail || event.data.error.message
        terminalFailure = {
          message: event.data.error.message || 'Agent 执行失败',
          code: /API Error|api_error|overloaded/i.test(detail || '')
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
      if (result?.summary) finalSummary = result.summary
      const wasStopped = runningAgents.get(sessionId)?.stopped
      runningAgents.delete(sessionId)
      const intent = takeEndIntent(sessionId)
        ?? (wasStopped ? 'user_stop' : undefined)
      const stopped = intent === 'user_stop' || intent === 'shutdown' || wasStopped
      const failed = Boolean(terminalFailure) && !stopped
      const finishOutcome: 'ok' | 'aborted' | 'error' = stopped
        ? 'aborted'
        : failed
          ? 'error'
          : 'ok'

      const hasPending = peekPendingSteers(sessionId).length > 0
      const shouldContinue = finishOutcome === 'ok' && hasPending

      void (async () => {
        if (intent === 'user_stop') {
          clearPendingSteers(sessionId)
          await markUserStop(sessionId, { assistantMsgId })
        } else if (intent === 'shutdown') {
          clearPendingSteers(sessionId)
          await markShutdown(sessionId, { assistantMsgId })
        } else if (failed && terminalFailure) {
          clearPendingSteers(sessionId)
          const msg = terminalFailure.message
          if (terminalFailure.code === 'api_error') {
            await markApiError(sessionId, msg, { assistantMsgId })
          } else {
            await markAgentError(sessionId, msg, { assistantMsgId })
          }
        } else if (shouldContinue) {
          await setBusy(sessionId)
        } else {
          await markSuccess(sessionId, { assistantMsgId })
        }

        // 回合结束：用 .design 的 projectName 回填会话标题（任何结局都可能已产出）
        void syncSessionTitleFromWorkspace(sessionId)

        console.log(`[agent] done for session ${sessionId}${shouldContinue ? ' (continued)' : ''}`)

        emitSSE(sessionId, {
          type: 'turn.finish',
          data: {
            messageId: assistantMsgId,
            summary: finalSummary || (failed ? terminalFailure?.message : undefined),
            outcome: finishOutcome,
            ...(shouldContinue ? { continued: true as const } : {}),
          },
        })

        if (shouldContinue) {
          await wakeNextPendingSteer(sessionId)
        }
      })()
    },
    onError: (err: Error, skipSSE = false) => {
      const wasStopped = runningAgents.get(sessionId)?.stopped
      runningAgents.delete(sessionId)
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

      // 失败/停止时丢弃排队，避免脏状态自动续跑
      clearPendingSteers(sessionId)

      void (async () => {
        if (kind === 'user_stop' || kind === 'abort_noise') {
          await markUserStop(sessionId, {
            assistantMsgId,
            message: '已停止执行',
          })
          return
        }
        if (kind === 'shutdown') {
          await markShutdown(sessionId, { assistantMsgId })
          return
        }
        if (kind === 'watchdog') {
          await markWatchdog(sessionId, err.message, { assistantMsgId })
        } else if (kind === 'api_error') {
          await markApiError(sessionId, err.message, { assistantMsgId })
        } else {
          await markAgentError(sessionId, err.message, { assistantMsgId })
        }
      })()

      if (skipSSE || kind === 'user_stop' || kind === 'abort_noise' || kind === 'shutdown') return
      const code = kind === 'watchdog' ? 'AGENT_WATCHDOG' : 'AGENT_FAILED'
      emitSSE(sessionId, {
        type: 'error',
        data: { error: appError(code, undefined, err.message) },
      })
    },
  }).then((handle) => {
    runningAgents.set(sessionId, {
      abort: handle.abort,
      interrupt: handle.interrupt,
      settled: handle.settled,
      enqueue: handle.enqueue,
      status: handle.status,
      startedAt: Date.now(),
    })
  }).catch((err) => {
    console.error(`[agent] failed to start for session ${sessionId}:`, err.message)
    clearPendingSteers(sessionId)
    void markStartFailed(sessionId, err.message)
  })
}

/**
 * 从 pendingSteers FIFO 取出下一条，晋升为正式 turn（resume 同一 claudeSessionId）。
 */
async function wakeNextPendingSteer(sessionId: string): Promise<void> {
  if (runningAgents.has(sessionId)) return
  const next = takeNextPendingSteer(sessionId)
  if (!next) return

  const session = await getSession(sessionId)
  if (!session) {
    clearPendingSteers(sessionId)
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
  await setBusy(sessionId)
  console.log(`[agent] waking pending steer for session ${sessionId}: ${next.text.slice(0, 50)}...`)
  startAgentForSession({
    sessionId,
    text: next.text,
    workspacePath: session.workspacePath || ensureSessionWorkspace(sessionId),
    designLibrary: session.designLibrary,
    designSkillId: session.designSkillId,
    assistantMsgId,
    claudeSessionId: session.claudeSessionId,
  })
}

// ===== Steer（运行中注入 / 排队接纳）=====
//
// 对标 OpenCode：
//   - 忙碌时始终接纳用户消息（写入 SSE + delivery:queued）
//   - 能注入 PromptQueue 则立刻 steer；否则 admit 到 pendingSteers
//   - 当前 run 结束后 FIFO wake successor，绝不因「队列已关闭」对用户报错

router.post('/sessions/:id/steer', async (req, res) => {
  const sessionId = req.params.id
  const text = (req.body?.text as string)?.trim()
  if (!text) return res.status(400).json({ error: appError('VALIDATION', 'text is required') })

  const session = await requireSession(req, res)
  if (!session) return

  const running = runningAgents.get(sessionId)
  if (running?.status === 'stopping' || running?.stopped) {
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

  let injected = false
  if (running && running.status === 'running') {
    injected = running.enqueue(createSteerUserMessage(text))
  }

  if (!injected) {
    // 队列已关闭或本轮已结束：接纳进 inbox，稍后 wake
    admitPendingSteer(sessionId, { id: userMessageId, text })
    emitSSE(sessionId, { type: 'message.upsert', data: { message: userMessage } })
    console.log(`[agent] steer admitted to pending for session ${sessionId}: ${text.slice(0, 50)}...`)

    if (!running || running.status === 'done') {
      // 空闲时直接拉起（用户在 turn 间隙追加）
      void wakeNextPendingSteer(sessionId)
    }

    return res.json({ ok: true, messageId: userMessageId, pending: true })
  }

  emitSSE(sessionId, { type: 'message.upsert', data: { message: userMessage } })
  console.log(`[agent] steer message enqueued for session ${sessionId}: ${text.slice(0, 50)}...`)
  res.json({ ok: true, messageId: userMessageId, pending: false })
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
  running.stopped = true
  setEndIntent(sessionId, 'user_stop')
  clearPendingSteers(sessionId)
  try {
    // 等待 SDK 真正停止与资源清理完成（参考 opencode RunCoordinator.interrupt）
    await awaitInterruptRunningAgent(sessionId, 'user', INTERRUPT_TIMEOUT_MS)
    // 权威落盘（onDone 可能已写过，幂等）
    await markUserStop(sessionId)
    res.json({ ok: true })
  } catch (e) {
    // 即使等待失败，agent 也已被标记 stopping，前端可正常处理
    console.error(`[agent] stop await failed for session ${sessionId}:`, (e as Error).message)
    await markUserStop(sessionId)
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
  const pending = pendingQuestions.get(sessionId)
  if (!pending) {
    return res.status(404).json({ error: appError('NOT_FOUND', '没有待回答的问题') })
  }
  pendingQuestions.delete(sessionId)
  pending.resolve(answers)
  res.json({ ok: true })
})

// ===== AskUserQuestion 答案（消息级，向后兼容旧客户端） =====

router.post('/sessions/:id/messages/:msgId/answer', (req, res) => {
  const answers = req.body?.answers as string[]
  if (!answers) return res.status(400).json({ error: appError('VALIDATION', 'answers required') })
  // 当前 agent 使用 sessionId 级队列（pendingQuestions），此处仅为兼容旧客户端
  answerQueues.get(req.params.msgId)?.(answers)
  answerQueues.delete(req.params.msgId)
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
