/**
 * SessionLifecycle — 占用 + 落盘 endedReason 的单一写入口。
 *
 * Occupancy（进程内）：idle | busy | retry — 驱动停按钮 / 执行中
 * Durable（磁盘）：status + endedReason/endedAt/endedMessage — 驱动列表徽章 / banner
 *
 * 禁止路由散落 updateSession({ status })。
 */
import {
  updateSession,
  getSession,
  readWorkspaceProjectName,
} from '@design-agent/agent-core'
import type {
  ChatSession,
  EndedReason,
  MessageOutcome,
  SessionOccupancy,
} from '@design-agent/shared'
import { statusForEndedReason } from '@design-agent/shared'
import { emitSSE, runningAgents } from './agent-state.js'

/** idle 不占 key（对标 OpenCode：缺省即 idle） */
const occupancyBySession = new Map<string, Exclude<SessionOccupancy, 'idle'>>()

/**
 * 主动结束意图（stop / shutdown 在 interrupt 前写入）。
 * 避免 awaitInterrupt 先删 runningAgents 导致 onDone 读不到 stopped。
 */
const endIntentBySession = new Map<string, EndedReason>()

export function setEndIntent(sessionId: string, reason: EndedReason): void {
  endIntentBySession.set(sessionId, reason)
}

export function takeEndIntent(sessionId: string): EndedReason | undefined {
  const v = endIntentBySession.get(sessionId)
  endIntentBySession.delete(sessionId)
  return v
}

export function peekEndIntent(sessionId: string): EndedReason | undefined {
  return endIntentBySession.get(sessionId)
}

export function getOccupancy(sessionId: string): SessionOccupancy {
  return occupancyBySession.get(sessionId) ?? 'idle'
}

export function clearOccupancy(sessionId: string): void {
  occupancyBySession.delete(sessionId)
}

/** 从 runningAgents / occupancy map 推断占用（bootstrap / SSE 首包） */
export function occupancyFromRuntime(sessionId: string): SessionOccupancy {
  const cached = occupancyBySession.get(sessionId)
  if (cached) return cached
  if (runningAgents.has(sessionId)) return { type: 'busy' }
  return 'idle'
}

export function enrichSession(
  session: ChatSession,
): ChatSession & { occupancy: SessionOccupancy } {
  return {
    ...session,
    occupancy: occupancyFromRuntime(session.id),
  }
}

async function publish(sessionId: string, session: ChatSession): Promise<ChatSession> {
  emitSSE(sessionId, {
    type: 'session_status',
    data: {
      occupancy: getOccupancy(sessionId),
      session,
    },
  })
  return session
}

async function writeEnd(
  sessionId: string,
  reason: EndedReason,
  message: string | undefined,
  opts?: { assistantMsgId?: string; outcome?: MessageOutcome; summary?: string },
): Promise<ChatSession | undefined> {
  occupancyBySession.delete(sessionId)
  const completedAt = Date.now()
  const current = await getSession(sessionId)
  const turnResults = opts?.assistantMsgId && opts.outcome
    ? [
        ...(current?.turnResults ?? []),
        {
          messageId: opts.assistantMsgId,
          outcome: opts.outcome,
          ...(opts.summary ? { summary: opts.summary.slice(0, 500) } : {}),
          completedAt,
        },
      ].slice(-200)
    : current?.turnResults
  const updated = await updateSession(sessionId, {
    status: statusForEndedReason(reason),
    endedReason: reason,
    endedAt: completedAt,
    endedMessage: message ? message.slice(0, 500) : undefined,
    turnResults,
  })
  if (!updated) return undefined
  return publish(sessionId, updated)
}

/**
 * 用工作空间 .design 的 config.projectName 回填会话标题。
 * Agent 策展标题优于首条消息截断；当前无手动改名入口，直接覆盖。
 * 标题变化时经 session_status SSE 推送，侧栏实时更新。
 */
export async function syncSessionTitleFromWorkspace(sessionId: string): Promise<void> {
  try {
    const session = await getSession(sessionId)
    if (!session?.workspacePath) return
    const name = readWorkspaceProjectName(session.workspacePath)
    if (!name || name === session.title) return
    const updated = await updateSession(sessionId, { title: name })
    if (updated) await publish(sessionId, updated)
  } catch (err) {
    console.warn(`[session-lifecycle] title sync failed for ${sessionId}:`, (err as Error).message)
  }
}

/** 开始执行：busy + disk running；清 ended* */
export async function setBusy(
  sessionId: string,
  extra?: {
    title?: string
    designLibrary?: string | undefined
    designSkillId?: string | undefined
  },
): Promise<ChatSession | undefined> {
  occupancyBySession.set(sessionId, { type: 'busy' })
  const patch: Partial<ChatSession> = {
    status: 'running',
    endedReason: undefined,
    endedAt: undefined,
    endedMessage: undefined,
  }
  if (extra?.title) patch.title = extra.title
  if (extra && 'designLibrary' in extra) patch.designLibrary = extra.designLibrary
  if (extra && 'designSkillId' in extra) patch.designSkillId = extra.designSkillId
  const updated = await updateSession(sessionId, patch)
  if (!updated) return undefined
  return publish(sessionId, updated)
}

/** Provider 重试占用（磁盘仍 running） */
export async function setRetry(
  sessionId: string,
  payload: { attempt: number; message: string; next?: number; action?: string },
): Promise<ChatSession | undefined> {
  occupancyBySession.set(sessionId, { type: 'retry', ...payload })
  const session = await getSession(sessionId)
  if (!session) return undefined
  return publish(sessionId, session)
}

export async function markSuccess(
  sessionId: string,
  opts?: { assistantMsgId?: string; summary?: string },
): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'success', undefined, {
    assistantMsgId: opts?.assistantMsgId,
    outcome: 'ok',
    summary: opts?.summary,
  })
}

export async function markUserStop(
  sessionId: string,
  opts?: { assistantMsgId?: string; message?: string },
): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'user_stop', opts?.message ?? '已停止执行', {
    assistantMsgId: opts?.assistantMsgId,
    outcome: 'aborted',
  })
}

export async function markShutdown(
  sessionId: string,
  opts?: { assistantMsgId?: string },
): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'shutdown', '服务关闭，运行被中断', {
    assistantMsgId: opts?.assistantMsgId,
    outcome: 'aborted',
  })
}

export async function markZombieHealed(sessionId: string): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'zombie_healed', '服务重启后已恢复为空闲')
}

export async function markWatchdog(
  sessionId: string,
  message: string,
  opts?: { assistantMsgId?: string },
): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'watchdog', message, {
    assistantMsgId: opts?.assistantMsgId,
    outcome: 'error',
  })
}

export async function markToolLoop(
  sessionId: string,
  message: string,
  opts?: { assistantMsgId?: string },
): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'tool_loop', message, {
    assistantMsgId: opts?.assistantMsgId,
    outcome: 'error',
  })
}

export async function markApiError(
  sessionId: string,
  message: string,
  opts?: { assistantMsgId?: string },
): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'api_error', message, {
    assistantMsgId: opts?.assistantMsgId,
    outcome: 'error',
  })
}

export async function markAgentError(
  sessionId: string,
  message: string,
  opts?: { assistantMsgId?: string },
): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'agent_error', message, {
    assistantMsgId: opts?.assistantMsgId,
    outcome: 'error',
  })
}

export async function markStartFailed(
  sessionId: string,
  message: string,
): Promise<ChatSession | undefined> {
  return writeEnd(sessionId, 'start_failed', message)
}

/** 根据 abort / error 文案分类（routes onError 用） */
export function classifyAgentFailure(
  err: Error,
  opts?: { interruptReason?: string | null; wasStopped?: boolean },
): 'user_stop' | 'shutdown' | 'watchdog' | 'api_error' | 'agent_error' {
  if (opts?.wasStopped || opts?.interruptReason === 'user') return 'user_stop'
  if (opts?.interruptReason === 'shutdown') return 'shutdown'
  if (opts?.interruptReason === 'watchdog') return 'watchdog'

  const msg = err.message || ''
  if (/看门狗|watchdog/i.test(msg)) return 'watchdog'
  if (/API Error|overloaded|rate_limit|529|429|Connection closed|stream closed/i.test(msg)) {
    return 'api_error'
  }
  return 'agent_error'
}
