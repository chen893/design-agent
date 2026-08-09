import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  ensureSessionWorkspace,
  sessionDir,
} from '@design-agent/agent-core'
import type { ChatSession } from '@design-agent/shared'

interface SessionPersistence {
  createSession(input: { id: string; title?: string; workspacePath: string }): ChatSession
  deleteSession(sessionId: string): boolean
}

export class SessionService {
  constructor(private readonly persistence: SessionPersistence) {}

  async create(title?: string): Promise<ChatSession> {
    const id = randomUUID()
    const workspacePath = ensureSessionWorkspace(id)
    try {
      return this.persistence.createSession({ id, title, workspacePath })
    } catch (error) {
      await rm(sessionDir(id), { recursive: true, force: true })
      throw error
    }
  }

  async delete(sessionId: string): Promise<boolean> {
    const sourceDir = sessionDir(sessionId)
    const tombstoneDir = join(
      dirname(sourceDir),
      `.${sessionId}.${randomUUID()}.deleting`,
    )
    const moved = existsSync(sourceDir)
    if (moved) await rename(sourceDir, tombstoneDir)

    try {
      const deleted = this.persistence.deleteSession(sessionId)
      if (!deleted && moved) await rename(tombstoneDir, sourceDir)
      if (!deleted) return false
    } catch (error) {
      if (moved) await rename(tombstoneDir, sourceDir)
      throw error
    }

    if (moved) {
      try {
        await rm(tombstoneDir, { recursive: true, force: true })
      } catch (error) {
        console.warn(`[sessions] failed to remove tombstone ${tombstoneDir}:`, error)
      }
    }
    return true
  }
}
