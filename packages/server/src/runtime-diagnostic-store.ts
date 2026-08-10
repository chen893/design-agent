import type { DatabaseSync } from 'node:sqlite'
import {
  RunDiagnosticDataSchema,
  type RunDiagnosticData,
} from '@design-agent/shared'
import type { RunDiagnosticRow } from './runtime-store-rows.js'
import type { RuntimeTurnStore } from './runtime-turn-store.js'

export interface RunDiagnosticRecord {
  id: number
  sessionId: string
  turnId: string
  occurredAt: number
  traceId?: string
  spanId?: string
  diagnostic: RunDiagnosticData
}

export class RuntimeDiagnosticStore {
  constructor(
    private readonly database: DatabaseSync,
    private readonly turns: RuntimeTurnStore,
  ) {}

  forTurn(turnId: string): RunDiagnosticRecord[] {
    this.turns.require(turnId)
    const rows = this.database.prepare(`
      SELECT id, session_id, turn_id, data_json, occurred_at, trace_id, span_id
      FROM run_diagnostics
      WHERE turn_id = ?
      ORDER BY id
    `).all(turnId) as RunDiagnosticRow[]
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      turnId: row.turn_id,
      occurredAt: row.occurred_at,
      ...(row.trace_id ? { traceId: row.trace_id } : {}),
      ...(row.span_id ? { spanId: row.span_id } : {}),
      diagnostic: RunDiagnosticDataSchema.parse(JSON.parse(row.data_json)),
    }))
  }

  record(
    turnId: string,
    diagnostic: RunDiagnosticData,
    traceId: string,
    spanId: string,
  ): void {
    const turn = this.turns.require(turnId)
    const data = RunDiagnosticDataSchema.parse(diagnostic)
    this.database.prepare(`
      INSERT INTO run_diagnostics (
        session_id, turn_id, data_json, occurred_at, trace_id, span_id
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      turn.sessionId,
      turn.id,
      JSON.stringify(data),
      data.occurredAt,
      traceId,
      spanId,
    )
  }
}
