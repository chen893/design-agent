import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  outcomeForEndedReason,
  type AssistantMessage,
  type ChatSession,
  type Message,
  type SessionStatus,
  type TurnResult,
} from '@design-agent/shared'
import {
  ensureDataRoot,
  sessionDir,
  sessionWorkspacePath,
  ensureSessionWorkspace,
  getSessionsRoot,
} from '../paths.js'
import { loadTranscriptMessages } from '../transcript.js'

const sessionMutationQueues = new Map<string, Promise<void>>()

async function withSessionMutation<T>(sessionId: string, mutate: () => Promise<T>): Promise<T> {
  const previous = sessionMutationQueues.get(sessionId) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  sessionMutationQueues.set(sessionId, current)

  await previous
  try {
    return await mutate()
  } finally {
    release()
    if (sessionMutationQueues.get(sessionId) === current) {
      sessionMutationQueues.delete(sessionId)
    }
  }
}

async function atomicWriteJson(path: string, data: unknown): Promise<void> {
  const parent = join(path, '..')
  await mkdir(parent, { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
  await rename(tmp, path)
}

function metaPath(sessionId: string): string {
  return join(sessionDir(sessionId), 'meta.json')
}

export async function createSession(title = '新建设计'): Promise<ChatSession> {
  ensureDataRoot()
  const id = randomUUID()
  const now = Date.now()
  const workspacePath = ensureSessionWorkspace(id)
  const session: ChatSession = {
    id,
    title,
    status: 'idle',
    mode: 'design',
    createdAt: now,
    updatedAt: now,
    workspacePath,
  }
  await atomicWriteJson(metaPath(id), session)
  return session
}

export async function getSession(id: string): Promise<ChatSession | undefined> {
  const path = metaPath(id)
  if (!existsSync(path)) return undefined
  try {
    const raw = await readFile(path, 'utf-8')
    return JSON.parse(raw) as ChatSession
  } catch {
    return undefined
  }
}

export async function updateSession(
  id: string,
  patch: Partial<ChatSession>,
): Promise<ChatSession | undefined> {
  return withSessionMutation(id, async () => {
    const current = await getSession(id)
    if (!current) return undefined
    const next: ChatSession = {
      ...current,
      ...patch,
      id: current.id,
      updatedAt: Date.now(),
    }
    if ('designLibrary' in patch && !patch.designLibrary) {
      delete next.designLibrary
    }
    if ('designSkillId' in patch && !patch.designSkillId) {
      delete next.designSkillId
    }
    if ('endedReason' in patch && patch.endedReason == null) delete next.endedReason
    if ('endedAt' in patch && patch.endedAt == null) delete next.endedAt
    if ('endedMessage' in patch && patch.endedMessage == null) delete next.endedMessage
    if ('turnResults' in patch && patch.turnResults == null) delete next.turnResults
    if ('claudeSessionId' in patch && !patch.claudeSessionId) {
      delete next.claudeSessionId
    }
    if (!next.workspacePath) {
      next.workspacePath = sessionWorkspacePath(id)
    }
    await atomicWriteJson(metaPath(id), next)
    return next
  })
}

export async function replaceSession(session: ChatSession): Promise<ChatSession> {
  return withSessionMutation(session.id, async () => {
    const next: ChatSession = {
      ...session,
      updatedAt: Date.now(),
    }
    if (!next.workspacePath) {
      next.workspacePath = sessionWorkspacePath(session.id)
    }
    await atomicWriteJson(metaPath(session.id), next)
    return next
  })
}

export async function listSessions(): Promise<ChatSession[]> {
  ensureDataRoot()
  if (!existsSync(getSessionsRoot())) return []
  const entries = await readdir(getSessionsRoot(), { withFileTypes: true })
  const sessions: ChatSession[] = []
  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const s = await getSession(ent.name)
    if (s) sessions.push(s)
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function deleteSession(id: string): Promise<boolean> {
  return withSessionMutation(id, async () => {
    const dir = sessionDir(id)
    if (!existsSync(dir)) return false
    await rm(dir, { recursive: true, force: true })
    return true
  })
}

/**
 * Load chat messages from Claude SDK transcript (authoritative).
 * Returns [] when no claudeSessionId yet.
 */
export async function getMessages(sessionId: string): Promise<Message[]> {
  const [session, messages] = await Promise.all([
    getSession(sessionId),
    loadTranscriptMessages(sessionId),
  ])
  if (!session) return messages
  const turnResults = session.turnResults?.length
    ? session.turnResults
    : session.endedReason && session.endedAt
      ? [{
          messageId: '',
          outcome: outcomeForEndedReason(session.endedReason),
          summary: session.endedMessage,
          completedAt: session.endedAt,
        }]
      : []
  return applyTurnResults(messages, turnResults)
}

export function applyTurnResults(messages: Message[], results: readonly TurnResult[]): Message[] {
  if (results.length === 0) return messages
  const next = [...messages]
  const used = new Set<number>()

  for (const result of [...results].sort((a, b) => a.completedAt - b.completedAt)) {
    let index = next.findIndex((message, candidate) => (
      !used.has(candidate)
      && message.role === 'assistant'
      && message.id === result.messageId
    ))
    if (index < 0) {
      for (let candidate = next.length - 1; candidate >= 0; candidate--) {
        const message = next[candidate]
        if (
          used.has(candidate)
          || message?.role !== 'assistant'
          || message.createdAt > result.completedAt
        ) continue
        index = candidate
        break
      }
    }
    if (index < 0) continue
    used.add(index)
    const message = next[index] as AssistantMessage
    next[index] = {
      ...message,
      outcome: result.outcome,
      summary: result.summary ?? message.summary,
      completedAt: Math.max(message.completedAt ?? message.createdAt, result.completedAt),
    }
  }
  return next
}

export type { ChatSession, Message, SessionStatus }
