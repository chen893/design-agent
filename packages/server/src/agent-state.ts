/**
 * 进程内 Agent 运行时状态（跨路由共享）
 *
 * 这些 Map 在路由间共享：
 *   - runningAgents: SDK 的运行句柄（含 interrupt 与 settled）
 *   - pendingSteers: 追加指令队列；当前 run 中断后由 successor 消费
 *   - pendingQuestions: AskUserQuestion 等待中的 resolver
 *   - sseQueues: 每个会话的 SSE 订阅回调列表
 *
 * 抽到独立模块的目的：
 *   1. 避免 routes/index.ts 单文件臃肿（SRP）
 *   2. 让多个路由文件能共享同一份状态，而不必全局变量
 */
import { randomUUID } from 'node:crypto'
import type { AbortReason, AgentRunHandle } from '@design-agent/agent-core'
import {
  AppError,
  appError,
  type AskUserQuestionCloseReason,
  type AskUserQuestionItem,
  type SSEEvent,
} from '@design-agent/shared'

export interface RunningAgent {
  runId: string
  status: 'starting' | 'running' | 'stopping' | 'finalizing' | 'done'
  startedAt: number
  stopped?: boolean
  /** 当前 run 被新的用户指令取代；结束后应启动 pending successor。 */
  superseded?: boolean
  finalizing: boolean
  handle?: AgentRunHandle
  handleReady: Promise<AgentRunHandle | null>
  finished: Promise<void>
  resolveHandle: (handle: AgentRunHandle | null) => void
  resolveFinished: () => void
}

/** 已接纳、待注入/待唤醒的排队指令（多条 FIFO） */
export type PendingSteer = {
  id: string
  text: string
}

/** 运行中的 agent：sessionId → 句柄 */
export const runningAgents = new Map<string, RunningAgent>()

/** 同步占用 session，关闭 runDesignAgent() 返回 handle 前的启动窗口。 */
export function claimRunSlot(sessionId: string): RunningAgent | null {
  if (runningAgents.has(sessionId)) return null

  let resolveHandle!: (handle: AgentRunHandle | null) => void
  let resolveFinished!: () => void
  const slot: RunningAgent = {
    runId: randomUUID(),
    status: 'starting',
    startedAt: Date.now(),
    finalizing: false,
    handleReady: new Promise((resolve) => { resolveHandle = resolve }),
    finished: new Promise((resolve) => { resolveFinished = resolve }),
    resolveHandle: (handle) => resolveHandle(handle),
    resolveFinished: () => resolveFinished(),
  }
  runningAgents.set(sessionId, slot)
  return slot
}

export function attachRunHandle(
  sessionId: string,
  runId: string,
  handle: AgentRunHandle,
): boolean {
  const slot = runningAgents.get(sessionId)
  if (!slot || slot.runId !== runId) {
    void handle.interrupt('shutdown').catch((err) => {
      console.warn(`[agent-state] failed to stop orphan run ${runId}:`, (err as Error).message)
    })
    return false
  }
  slot.handle = handle
  if (slot.status === 'starting') slot.status = 'running'
  slot.resolveHandle(handle)
  return true
}

export function beginRunFinalization(sessionId: string, runId: string): boolean {
  const slot = runningAgents.get(sessionId)
  if (!slot || slot.runId !== runId || slot.finalizing) return false
  slot.finalizing = true
  slot.status = 'finalizing'
  return true
}

export function releaseRunSlot(sessionId: string, runId: string): boolean {
  const slot = runningAgents.get(sessionId)
  if (!slot || slot.runId !== runId) return false
  slot.status = 'done'
  slot.resolveHandle(slot.handle ?? null)
  runningAgents.delete(sessionId)
  slot.resolveFinished()
  return true
}

/**
 * 已接纳的追加指令。当前 run 完成或被 supersede 后，FIFO 唤醒 successor run。
 */
export const pendingSteers = new Map<string, PendingSteer[]>()

export function admitPendingSteer(sessionId: string, item: PendingSteer): void {
  const list = pendingSteers.get(sessionId) ?? []
  list.push(item)
  pendingSteers.set(sessionId, list)
}

export function prependPendingSteer(sessionId: string, item: PendingSteer): void {
  const list = pendingSteers.get(sessionId) ?? []
  pendingSteers.set(sessionId, [item, ...list])
}

export function peekPendingSteers(sessionId: string): PendingSteer[] {
  return pendingSteers.get(sessionId) ?? []
}

/** 取出队首一条；其余仍留在 inbox */
export function takeNextPendingSteer(sessionId: string): PendingSteer | undefined {
  const list = pendingSteers.get(sessionId)
  if (!list || list.length === 0) return undefined
  const next = list.shift()!
  if (list.length === 0) pendingSteers.delete(sessionId)
  else pendingSteers.set(sessionId, list)
  return next
}

export function clearPendingSteers(sessionId: string): void {
  pendingSteers.delete(sessionId)
}

/** AskUserQuestion 等待答案：sessionId → resolve/reject */
export type PendingQuestionHandlers = {
  id: string
  resolve: (answers: string[]) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
  questions?: AskUserQuestionItem[]
  onClose?: (reason: AskUserQuestionCloseReason) => void
}
export const pendingQuestions = new Map<string, PendingQuestionHandlers>()

export function createPendingQuestion(
  sessionId: string,
  timeoutMs: number,
  onClose?: (reason: AskUserQuestionCloseReason) => void,
  questions?: AskUserQuestionItem[],
): Promise<string[]> {
  cancelPendingQuestion(sessionId, 'superseded')
  const id = randomUUID()
  return new Promise<string[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      const pending = pendingQuestions.get(sessionId)
      if (!pending || pending.id !== id) return
      pendingQuestions.delete(sessionId)
      const error = new AppError(appError('ASK_USER_TIMEOUT'))
      pending.onClose?.('timeout')
      reject(error)
    }, timeoutMs)
    pendingQuestions.set(sessionId, { id, resolve, reject, timer, questions, onClose })
  })
}

export function getPendingQuestion(sessionId: string): AskUserQuestionItem[] | undefined {
  return pendingQuestions.get(sessionId)?.questions
}

export function answerPendingQuestion(sessionId: string, answers: string[]): boolean {
  const pending = pendingQuestions.get(sessionId)
  if (!pending) return false
  pendingQuestions.delete(sessionId)
  clearTimeout(pending.timer)
  pending.onClose?.(answers.every((answer) => !answer.trim()) ? 'cancelled' : 'answered')
  pending.resolve(answers)
  return true
}

export function cancelPendingQuestion(sessionId: string, reason: string): boolean {
  const pending = pendingQuestions.get(sessionId)
  if (!pending) return false
  pendingQuestions.delete(sessionId)
  clearTimeout(pending.timer)
  pending.onClose?.(reason === 'superseded' ? 'superseded' : 'cancelled')
  pending.reject(new AppError(appError('ASK_USER_CANCELLED', undefined, reason)))
  return true
}

/** SSE 订阅：sessionId → 回调列表 */
export const sseQueues = new Map<string, Array<(event: SSEEvent) => void>>()

/**
 * 向会话的所有 SSE 订阅者推送事件
 * 集中在这里，便于后续扩展（如广播/过滤）
 */
export function emitSSE(sessionId: string, event: SSEEvent): void {
  sseQueues.get(sessionId)?.forEach((cb) => cb(event))
}

/**
 * 请求中断运行中的 agent 并等待 SDK 真正停止与资源清理完成。
 *
 * 参考opencode RunCoordinator.interrupt：stopping=true + Fiber.interrupt + await done。
 * 同时清理 pendingQuestions 的 resolver（避免 AskUserQuestion Promise 悬挂 120s）。
 */
export async function awaitInterruptRunningAgent(
  sessionId: string,
  reason: AbortReason = 'shutdown',
  timeoutMs = 10_000,
): Promise<void> {
  const slot = runningAgents.get(sessionId)
  if (!slot) {
    // 仍需清理 pendingQuestions
    cancelPendingQuestion(sessionId, reason)
    return
  }
  slot.status = 'stopping'
  if (reason === 'user') slot.stopped = true
  if (reason === 'superseded') slot.superseded = true
  cancelPendingQuestion(sessionId, reason)

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`interrupt timeout after ${timeoutMs}ms`)),
      timeoutMs,
    )
  })
  try {
    await Promise.race([
      (async () => {
        const handle = await slot.handleReady
        if (handle) await handle.interrupt(reason)
        await slot.finished
      })(),
      timeout,
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 异步清理：中断并等待 SDK 真正停止（用于进程退出前的优雅关闭）
 */
export async function cleanupSessionStateAsync(sessionId: string, timeoutMs = 10_000): Promise<void> {
  clearPendingSteers(sessionId)
  await awaitInterruptRunningAgent(sessionId, 'shutdown', timeoutMs)
  sseQueues.delete(sessionId)
}

/**
 * 优雅关闭：中断所有运行中的 agent 并等待清理完成。
 * 用于进程退出前（SIGINT/SIGTERM），确保 SDK 子进程被干净终止。
 *
 * 调用方应在 interrupt 前/后通过 SessionLifecycle.markShutdown 落盘。
 */
export async function shutdownAllAgents(timeoutMs = 8_000): Promise<string[]> {
  const sessionIds = Array.from(new Set([
    ...runningAgents.keys(),
    ...pendingSteers.keys(),
  ]))
  if (sessionIds.length === 0) return []
  console.log(`[agent-state] shutting down ${sessionIds.length} running agent(s)`)
  await Promise.allSettled(
    sessionIds.map((id) => cleanupSessionStateAsync(id, timeoutMs).catch((e) =>
      console.warn(`[agent-state] shutdown for ${id} failed:`, (e as Error).message),
    )),
  )
  return sessionIds
}
