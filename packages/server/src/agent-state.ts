/**
 * 进程内 Agent 运行时状态（跨路由共享）
 *
 * 这些 Map 在路由间共享：
 *   - runningAgents: SDK 的运行句柄（含 interrupt 与 settled）
 *   - pendingSteers: 队列已关闭时仍接纳的排队指令（对标 OpenCode SessionInput admit）
 *   - pendingQuestions: AskUserQuestion 等待中的 resolver
 *   - sseQueues: 每个会话的 SSE 订阅回调列表
 *
 * 抽到独立模块的目的：
 *   1. 避免 routes/index.ts 单文件臃肿（SRP）
 *   2. 让多个路由文件能共享同一份状态，而不必全局变量
 */
import type { AbortReason } from '@design-agent/agent-core'
import type { SSEEvent } from '@design-agent/shared'

export interface RunningAgent {
  /** 兼容旧接口：fire-and-forget 中断 */
  abort: () => void
  /** 请求中断并等待 SDK 真正停止与资源清理完成 */
  interrupt: (reason?: AbortReason) => Promise<void>
  /** SDK query 真正结束后 resolve */
  settled: Promise<void>
  /** 向运行中的会话注入消息（steer）；队列已关闭时返回 false */
  enqueue: (message: unknown) => boolean
  /** 运行状态 */
  status: 'running' | 'stopping' | 'done'
  startedAt: number
  /** 用户主动停止标志（routes 层 stop 时设置） */
  stopped?: boolean
}

/** 已接纳、待注入/待唤醒的排队指令（多条 FIFO） */
export type PendingSteer = {
  id: string
  text: string
}

/** 运行中的 agent：sessionId → 句柄 */
export const runningAgents = new Map<string, RunningAgent>()

/**
 * PromptQueue 已关闭或当前无 running 时仍接纳的排队指令。
 * onDone 时 FIFO 唤醒 successor run（对标 OpenCode pendingWake）。
 */
export const pendingSteers = new Map<string, PendingSteer[]>()

export function admitPendingSteer(sessionId: string, item: PendingSteer): void {
  const list = pendingSteers.get(sessionId) ?? []
  list.push(item)
  pendingSteers.set(sessionId, list)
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
  resolve: (answers: string[]) => void
  reject: (err: Error) => void
}
export const pendingQuestions = new Map<string, PendingQuestionHandlers>()

/** AskUserQuestion 消息级答案队列：msgId → resolver（保留兼容旧客户端） */
export const answerQueues = new Map<string, (answers: string[]) => void>()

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
 * 静默终止运行中的 agent（fire-and-forget，兼容旧接口）
 * 新代码应优先使用 awaitInterruptRunningAgent
 */
export function abortRunningAgent(sessionId: string): void {
  const running = runningAgents.get(sessionId)
  if (!running) return
  try {
    running.abort()
  } catch {
    // abort 失败不阻塞流程
  }
  runningAgents.delete(sessionId)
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
  const running = runningAgents.get(sessionId)
  if (!running) {
    // 仍需清理 pendingQuestions
    rejectPendingQuestion(sessionId, reason)
    return
  }
  // 清理 AskUserQuestion 的 resolver，避免悬挂
  rejectPendingQuestion(sessionId, reason)
  try {
    // 等待 interrupt 完成，附加超时兜底（SDK 清理理论上 2-5s，10s 足够）
    await Promise.race([
      running.interrupt(reason),
      new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error(`interrupt timeout after ${timeoutMs}ms`)), timeoutMs),
      ),
    ])
  } catch (e) {
    console.warn(`[agent-state] interrupt failed for session ${sessionId}:`, (e as Error).message)
    // 即使 interrupt 失败，也继续清理
  } finally {
    runningAgents.delete(sessionId)
  }
}

/** 拒绝（清理）pendingQuestions 的 resolver */
function rejectPendingQuestion(sessionId: string, reason: AbortReason): void {
  const pending = pendingQuestions.get(sessionId)
  if (!pending) return
  pendingQuestions.delete(sessionId)
  try {
    pending.reject(new Error(`AskUserQuestion cancelled (${reason})`))
  } catch {
    // reject 失败不阻塞
  }
  console.log(`[agent-state] rejected pending question for session ${sessionId} (reason=${reason})`)
}

/** 清理会话相关的所有运行时状态（同步，用于 delete session 等） */
export function cleanupSessionState(sessionId: string): void {
  // 先清理 pendingQuestions
  rejectPendingQuestion(sessionId, 'shutdown')
  clearPendingSteers(sessionId)
  // fire-and-forget 中断（delete session 时不需要等待）
  const running = runningAgents.get(sessionId)
  if (running) {
    try { running.abort() } catch { /* ignore */ }
  }
  runningAgents.delete(sessionId)
  sseQueues.delete(sessionId)
}

/**
 * 异步清理：中断并等待 SDK 真正停止（用于进程退出前的优雅关闭）
 */
export async function cleanupSessionStateAsync(sessionId: string): Promise<void> {
  clearPendingSteers(sessionId)
  await awaitInterruptRunningAgent(sessionId, 'shutdown')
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
    sessionIds.map((id) => cleanupSessionStateAsync(id).catch((e) =>
      console.warn(`[agent-state] shutdown for ${id} failed:`, (e as Error).message),
    )),
  )
  void timeoutMs
  return sessionIds
}
