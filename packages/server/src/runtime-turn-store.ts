import type { DatabaseSync } from 'node:sqlite'
import type { Turn } from '@design-agent/shared'
import { RESTART_CONTEXT_LIMITS } from './runtime-context-limits.js'
import {
  RuntimeStopReasonSchema,
  type RuntimeAnsweredQuestion,
  type RuntimeStopReason,
  type RuntimeTurn,
} from './runtime-records.js'
import {
  toRuntimeAnsweredQuestion,
  toRuntimeTurn,
} from './runtime-store-projection.js'
import type { QuestionRow, TurnRow } from './runtime-store-rows.js'
import {
  ACTIVE_STATES,
  toPublicTurn,
} from './runtime-terminal-projection.js'

export interface AgentTaskContextWindow {
  turns: RuntimeTurn[]
  answeredQuestions: RuntimeAnsweredQuestion[]
  truncated: boolean
}

export class RuntimeTurnStore {
  constructor(
    private readonly database: DatabaseSync,
    private readonly transaction: <T>(operation: () => T) => T,
  ) {}

  markRunning(turnId: string): RuntimeTurn {
    const changed = this.database.prepare(`
      UPDATE turns SET state = 'running'
      WHERE id = ? AND state = 'starting'
    `).run(turnId)
    if (Number(changed.changes) !== 1) {
      throw new Error(`Invalid turn transition to running: ${turnId}`)
    }
    return this.require(turnId)
  }

  setTraceContext(turnId: string, traceId: string, rootSpanId: string): RuntimeTurn {
    const changed = this.database.prepare(`
      UPDATE turns SET trace_id = ?, root_span_id = ?
      WHERE id = ? AND state = 'starting' AND trace_id IS NULL AND root_span_id IS NULL
    `).run(traceId, rootSpanId, turnId)
    if (Number(changed.changes) !== 1) {
      throw new Error(`Turn cannot accept trace context: ${turnId}`)
    }
    return this.require(turnId)
  }

  updateProviderSessionId(turnId: string, providerSessionId: string): RuntimeTurn {
    const changed = this.database.prepare(`
      UPDATE turns SET provider_session_id = ?
      WHERE id = ? AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
    `).run(providerSessionId, turnId)
    if (Number(changed.changes) !== 1) {
      throw new Error(`Inactive turn cannot accept provider identity: ${turnId}`)
    }
    return this.require(turnId)
  }

  markStopping(turnId: string, reason: RuntimeStopReason): RuntimeTurn {
    const stopReason = RuntimeStopReasonSchema.parse(reason)
    const changed = this.database.prepare(`
      UPDATE turns
      SET state = 'stopping', stop_reason = COALESCE(stop_reason, ?)
      WHERE id = ? AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
    `).run(stopReason, turnId)
    if (Number(changed.changes) !== 1) {
      throw new Error(`Invalid turn transition to stopping: ${turnId}`)
    }
    return this.require(turnId)
  }

  active(sessionId: string): RuntimeTurn | undefined {
    const placeholders = ACTIVE_STATES.map(() => '?').join(', ')
    const row = this.database.prepare(`
      SELECT * FROM turns WHERE session_id = ? AND state IN (${placeholders})
      ORDER BY admission_seq DESC LIMIT 1
    `).get(sessionId, ...ACTIVE_STATES) as TurnRow | undefined
    return row ? toRuntimeTurn(row) : undefined
  }

  get(turnId: string): RuntimeTurn | undefined {
    const row = this.database.prepare('SELECT * FROM turns WHERE id = ?')
      .get(turnId) as TurnRow | undefined
    return row ? toRuntimeTurn(row) : undefined
  }

  require(turnId: string): RuntimeTurn {
    const turn = this.get(turnId)
    if (!turn) throw new Error(`Turn not found: ${turnId}`)
    return turn
  }

  getPublic(turnId: string): Turn | undefined {
    const turn = this.get(turnId)
    return turn ? toPublicTurn(turn) : undefined
  }

  listForSession(sessionId: string): RuntimeTurn[] {
    const rows = this.database.prepare(`
      SELECT * FROM turns WHERE session_id = ? ORDER BY admission_seq
    `).all(sessionId) as TurnRow[]
    return rows.map((row) => toRuntimeTurn(row))
  }

  contextForTurn(turnId: string, maxTurns: number): AgentTaskContextWindow {
    if (
      !Number.isSafeInteger(maxTurns)
      || maxTurns < RESTART_CONTEXT_LIMITS.minTurns
      || maxTurns > RESTART_CONTEXT_LIMITS.maxTurns
    ) {
      throw new Error(
        `maxRestartContextTurns must be between ${RESTART_CONTEXT_LIMITS.minTurns}`
        + ` and ${RESTART_CONTEXT_LIMITS.maxTurns}`,
      )
    }
    return this.transaction(() => {
      const turn = this.require(turnId)
      const sourceId = turn.intent.type === 'recover' ? turn.intent.sourceTurnId : turn.id
      const sourceRow = this.database.prepare(`
        SELECT * FROM turns WHERE id = ? AND session_id = ?
      `).get(sourceId, turn.sessionId) as TurnRow | undefined
      if (!sourceRow) throw new Error(`Recovery source not found: ${turn.id}`)

      const promptRow = this.database.prepare(`
        SELECT * FROM turns
        WHERE session_id = ?
          AND admission_seq <= ?
          AND json_extract(intent_json, '$.type') = 'prompt'
        ORDER BY admission_seq DESC
        LIMIT 1
      `).get(turn.sessionId, sourceRow.admission_seq) as TurnRow | undefined
      if (!promptRow) throw new Error(`Turn has no prompt context: ${turn.id}`)

      const recentCapacity = maxTurns - 1
      const recentRows = this.database.prepare(`
        SELECT * FROM turns
        WHERE session_id = ?
          AND admission_seq > ?
          AND admission_seq <= ?
        ORDER BY admission_seq DESC
        LIMIT ?
      `).all(
        turn.sessionId,
        promptRow.admission_seq,
        sourceRow.admission_seq,
        recentCapacity + 1,
      ) as TurnRow[]
      const latestSteerRow = this.database.prepare(`
        SELECT * FROM turns
        WHERE session_id = ?
          AND admission_seq > ?
          AND admission_seq <= ?
          AND json_extract(intent_json, '$.type') = 'steer'
        ORDER BY admission_seq DESC
        LIMIT 1
      `).get(
        turn.sessionId,
        promptRow.admission_seq,
        sourceRow.admission_seq,
      ) as TurnRow | undefined
      const truncated = recentRows.length > recentCapacity
      let selectedRecentRows = recentRows.slice(0, recentCapacity)
      if (
        latestSteerRow
        && !selectedRecentRows.some((row) => row.id === latestSteerRow.id)
      ) {
        selectedRecentRows = [
          ...selectedRecentRows.slice(0, recentCapacity - 1),
          latestSteerRow,
        ]
      }
      selectedRecentRows.sort((left, right) => left.admission_seq - right.admission_seq)
      const selectedRows = [promptRow, ...selectedRecentRows]
      const selectedTurnPlaceholders = selectedRows.map(() => '?').join(', ')
      const questionRows = this.database.prepare(`
        SELECT q.* FROM questions q
        JOIN turns t ON t.id = q.turn_id
        WHERE q.session_id = ?
          AND q.status = 'answered'
          AND q.answers_json IS NOT NULL
          AND q.turn_id IN (${selectedTurnPlaceholders})
        ORDER BY t.admission_seq, q.rowid
      `).all(
        turn.sessionId,
        ...selectedRows.map((row) => row.id),
      ) as QuestionRow[]
      return {
        turns: selectedRows.map((row) => toRuntimeTurn(row)),
        answeredQuestions: questionRows.map((row) => toRuntimeAnsweredQuestion(row)),
        truncated,
      }
    })
  }
}
