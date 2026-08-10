import type { DatabaseSync } from 'node:sqlite'
import {
  RuntimeEventSchema,
  SSEEventSchema,
  type RuntimeEvent,
  type SSEEvent,
} from '@design-agent/shared'
import type { RuntimeSessionStore } from './runtime-session-store.js'
import type { EventRow } from './runtime-store-rows.js'
import { monotonicTimestamp } from './runtime-terminal-projection.js'

export type EventCursorStatus =
  | { replayable: true; cursor: number }
  | {
      replayable: false
      cursor: number
      reason: 'cursor_expired' | 'cursor_ahead'
    }

export class RuntimeEventStore {
  constructor(
    private readonly database: DatabaseSync,
    private readonly sessions: RuntimeSessionStore,
    private readonly retentionCount: number,
  ) {}

  append(sessionId: string, turnId: string | null, event: SSEEvent): RuntimeEvent {
    const validatedEvent = SSEEventSchema.parse(event)
    const seq = this.lastSequence(sessionId) + 1
    const session = this.sessions.getRecord(sessionId)
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    const occurredAt = monotonicTimestamp(session.updatedAt)
    this.database.prepare(`
      UPDATE sessions
      SET last_event_seq = ?, updated_at = MAX(updated_at, ?)
      WHERE id = ?
    `).run(seq, occurredAt, sessionId)
    this.database.prepare(`
      INSERT INTO events (session_id, seq, turn_id, type, data_json, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      seq,
      turnId,
      validatedEvent.type,
      JSON.stringify(validatedEvent.data),
      occurredAt,
    )
    this.database.prepare(`
      DELETE FROM events WHERE session_id = ? AND seq <= ?
    `).run(sessionId, seq - this.retentionCount)
    return {
      ...validatedEvent,
      seq,
      sessionId,
      ...(turnId ? { turnId } : {}),
      occurredAt,
    } as RuntimeEvent
  }

  eventsAfter(sessionId: string, after: number, limit = 1_000): RuntimeEvent[] {
    const rows = this.database.prepare(`
      SELECT seq, session_id, turn_id, type, data_json, occurred_at
      FROM events
      WHERE session_id = ? AND seq > ?
      ORDER BY seq
      LIMIT ?
    `).all(sessionId, after, limit) as EventRow[]
    return rows.map((row) => RuntimeEventSchema.parse({
      seq: row.seq,
      sessionId: row.session_id,
      ...(row.turn_id ? { turnId: row.turn_id } : {}),
      occurredAt: row.occurred_at,
      type: row.type,
      data: JSON.parse(row.data_json),
    }))
  }

  cursorStatus(sessionId: string, after: number): EventCursorStatus {
    const latest = this.lastSequence(sessionId)
    if (after > latest) {
      return { replayable: false, cursor: latest, reason: 'cursor_ahead' }
    }
    const row = this.database.prepare(`
      SELECT MIN(seq) AS oldest FROM events WHERE session_id = ?
    `).get(sessionId) as { oldest: number | null }
    if (row.oldest !== null && after < row.oldest - 1) {
      return { replayable: false, cursor: latest, reason: 'cursor_expired' }
    }
    return { replayable: true, cursor: after }
  }

  lastSequence(sessionId: string): number {
    const row = this.database.prepare(`
      SELECT last_event_seq FROM sessions WHERE id = ?
    `).get(sessionId) as { last_event_seq: number } | undefined
    if (!row) throw new Error(`Session not found: ${sessionId}`)
    return row.last_event_seq
  }
}
