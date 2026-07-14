/**
 * 会话卫生：愈合僵尸 running、清理历史空草稿。
 * 在进程启动与 listSessions 时调用，避免侧栏徽章与 SESSION_BUSY 误伤。
 */
import {
  listSessions,
  deleteSession,
  getSession,
} from '@design-agent/agent-core'
import type { ChatSession } from '@design-agent/shared'
import { runningAgents } from './agent-state.js'
import { markZombieHealed, occupancyFromRuntime } from './session-lifecycle.js'

const DEFAULT_DRAFT_TITLE = '新建设计'
/** 空草稿至少闲置多久才 GC，避免 create→首条消息之间的竞态 */
const EMPTY_DRAFT_MIN_AGE_MS = 60_000

export async function healZombieRunningSessions(): Promise<number> {
  const sessions = await listSessions()
  let healed = 0
  for (const s of sessions) {
    if (s.status !== 'running') continue
    if (runningAgents.has(s.id)) continue
    await markZombieHealed(s.id)
    healed += 1
  }
  if (healed > 0) {
    console.log(`[server] healed ${healed} zombie running session(s)`)
  }
  return healed
}

/** 删除无 Claude 会话、默认标题的空草稿 */
export async function gcEmptyDraftSessions(): Promise<number> {
  const sessions = await listSessions()
  const now = Date.now()
  let removed = 0
  for (const s of sessions) {
    if (s.title !== DEFAULT_DRAFT_TITLE) continue
    if (s.status === 'running' || runningAgents.has(s.id)) continue
    if (now - s.createdAt < EMPTY_DRAFT_MIN_AGE_MS) continue
    if (s.claudeSessionId) continue
    await deleteSession(s.id)
    removed += 1
  }
  if (removed > 0) {
    console.log(`[server] gc removed ${removed} empty draft session(s)`)
  }
  return removed
}

export async function runSessionHygiene(opts?: { gcEmpty?: boolean }): Promise<void> {
  await healZombieRunningSessions()
  if (opts?.gcEmpty !== false) {
    await gcEmptyDraftSessions()
  }
}

/** 单会话：meta=running 但无进程句柄 → heal，返回权威会话 */
export async function reconcileSession(session: ChatSession): Promise<ChatSession> {
  if (session.status === 'running' && !runningAgents.has(session.id)) {
    const updated = await markZombieHealed(session.id)
    return updated ?? { ...session, status: 'idle', endedReason: 'zombie_healed' }
  }
  return session
}

export async function listSessionsHealthy(): Promise<ChatSession[]> {
  await healZombieRunningSessions()
  await gcEmptyDraftSessions()
  return listSessions()
}

export async function getSessionHealthy(id: string): Promise<ChatSession | undefined> {
  const s = await getSession(id)
  if (!s) return undefined
  return reconcileSession(s)
}

/** GET 响应：附带进程内 occupancy */
export async function getSessionWithOccupancy(id: string) {
  const s = await getSessionHealthy(id)
  if (!s) return undefined
  return { ...s, occupancy: occupancyFromRuntime(s.id) }
}
