import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  ChatSessionSchema,
  type ChatSession,
} from '@design-agent/shared'
import type { RuntimeSessionRecord } from './runtime-records.js'
import {
  publicSessionResult,
  toRuntimeSessionRecord,
} from './runtime-store-projection.js'
import type { SessionRow, TurnRow } from './runtime-store-rows.js'
import {
  TERMINAL_STATES,
  monotonicTimestamp,
} from './runtime-terminal-projection.js'

const DEFAULT_SESSION_TITLE = '新建设计'

export class RuntimeSessionStore {
  constructor(private readonly database: DatabaseSync) {}

  create(input: { id?: string; title?: string; workspacePath: string }): ChatSession {
    const id = input.id ?? randomUUID()
    const now = Date.now()
    const suppliedTitle = input.title?.trim()
    this.database.prepare(`
      INSERT INTO sessions (
        id, title, title_is_auto, created_at, updated_at, workspace_path
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      id,
      suppliedTitle || DEFAULT_SESSION_TITLE,
      suppliedTitle ? 0 : 1,
      now,
      now,
      input.workspacePath,
    )
    return this.require(id)
  }

  get(id: string): ChatSession | undefined {
    const row = this.getRow(id)
    return row ? this.toPublic(row) : undefined
  }

  require(id: string): ChatSession {
    const session = this.get(id)
    if (!session) throw new Error(`Session not found: ${id}`)
    return session
  }

  list(): ChatSession[] {
    const rows = this.database.prepare(`
      SELECT * FROM sessions ORDER BY updated_at DESC, rowid DESC
    `).all() as SessionRow[]
    return rows.map((row) => this.toPublic(row))
  }

  getRecord(id: string): RuntimeSessionRecord | undefined {
    const row = this.getRow(id)
    return row ? toRuntimeSessionRecord(row) : undefined
  }

  requireRecord(id: string): RuntimeSessionRecord {
    const session = this.getRecord(id)
    if (!session) throw new Error(`Session not found: ${id}`)
    return session
  }

  listRecords(): RuntimeSessionRecord[] {
    const rows = this.database.prepare(`
      SELECT * FROM sessions ORDER BY updated_at DESC, rowid DESC
    `).all() as SessionRow[]
    return rows.map((row) => toRuntimeSessionRecord(row))
  }

  update(
    id: string,
    patch: { title?: string; designLibrary?: string | null; designSkillId?: string | null },
  ): ChatSession | undefined {
    const currentRow = this.getRow(id)
    if (!currentRow) return undefined
    const current = this.toPublic(currentRow)
    this.database.prepare(`
      UPDATE sessions
      SET title = ?, title_is_auto = ?,
          design_library_id = ?, design_skill_id = ?, updated_at = ?
      WHERE id = ?
    `).run(
      patch.title ?? current.title,
      patch.title === undefined ? currentRow.title_is_auto : 0,
      patch.designLibrary === undefined ? current.designLibrary ?? null : patch.designLibrary,
      patch.designSkillId === undefined ? current.designSkillId ?? null : patch.designSkillId,
      monotonicTimestamp(current.updatedAt),
      id,
    )
    return this.require(id)
  }

  delete(id: string): boolean {
    return Number(this.database.prepare('DELETE FROM sessions WHERE id = ?').run(id).changes) > 0
  }

  isAutoTitle(sessionId: string): boolean {
    return this.getRow(sessionId)?.title_is_auto === 1
  }

  touch(sessionId: string, now: number): void {
    this.database.prepare(`
      UPDATE sessions SET updated_at = MAX(updated_at, ?) WHERE id = ?
    `).run(now, sessionId)
  }

  private getRow(sessionId: string): SessionRow | undefined {
    return this.database.prepare('SELECT * FROM sessions WHERE id = ?')
      .get(sessionId) as SessionRow | undefined
  }

  private toPublic(row: SessionRow): ChatSession {
    const latest = this.database.prepare(`
      SELECT * FROM turns
      WHERE session_id = ? ORDER BY admission_seq DESC LIMIT 1
    `).get(row.id) as TurnRow | undefined
    const active = this.database.prepare(`
      SELECT id FROM turns
      WHERE session_id = ? AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
      LIMIT 1
    `).get(row.id) as Pick<TurnRow, 'id'> | undefined
    const session = {
      id: row.id,
      title: row.title,
      activity: active ? 'running' as const : 'idle' as const,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.design_library_id ? { designLibrary: row.design_library_id } : {}),
      ...(row.design_skill_id ? { designSkillId: row.design_skill_id } : {}),
      ...(latest ? { latestTurnId: latest.id } : {}),
      ...(active ? { activeTurnId: active.id } : {}),
      ...(latest && TERMINAL_STATES.includes(latest.state)
        ? { lastResult: publicSessionResult(latest) }
        : {}),
      ...(latest
        && (latest.state === 'failed' || latest.state === 'interrupted')
        && (latest.recovery_mode === 'resume' || latest.recovery_mode === 'restart_with_context')
        ? { recovery: { turnId: latest.id, mode: latest.recovery_mode } }
        : {}),
    }
    return ChatSessionSchema.parse(session)
  }
}
