import type { DatabaseSync } from 'node:sqlite'
import {
  ActiveRunStatusSchema,
  AgentEventSchema,
  type AgentEvent,
  type RuntimeEvent,
  type SSEEvent,
} from '@design-agent/shared'
import type { RuntimeCanvasGenerationStore } from './runtime-canvas-generation-store.js'
import { normalizeCanvasEvent } from './runtime-canvas-projection.js'
import type { RuntimeMessageStore } from './runtime-message-store.js'
import {
  projectAgentPart,
  sanitizeAgentEvent,
} from './runtime-public-projection.js'
import type { RuntimeTurn } from './runtime-records.js'
import type { RuntimeSessionStore } from './runtime-session-store.js'
import {
  assertAgentEventOwnership,
  byteLengthOfJson,
} from './runtime-store-policy.js'
import {
  ACTIVE_STATES,
  TERMINAL_STATES,
} from './runtime-terminal-projection.js'
import type { RuntimeTurnStore } from './runtime-turn-store.js'

export class AgentEventBudgetExceededError extends Error {
  constructor(readonly turnId: string) {
    super(`Agent event ingress limit exceeded for turn: ${turnId}`)
    this.name = 'AgentEventBudgetExceededError'
  }
}

interface RuntimeAgentEventStoreDependencies {
  database: DatabaseSync
  transaction: <T>(operation: () => T) => T
  maxBytesPerTurn: number
  turns: RuntimeTurnStore
  sessions: RuntimeSessionStore
  messages: RuntimeMessageStore
  canvasGenerations: RuntimeCanvasGenerationStore
  appendEvent: (sessionId: string, turnId: string, event: SSEEvent) => RuntimeEvent
}

export class RuntimeAgentEventStore {
  constructor(private readonly dependencies: RuntimeAgentEventStoreDependencies) {}

  record(turnId: string, event: AgentEvent): RuntimeEvent | undefined {
    return this.dependencies.transaction(() => {
      const turn = this.dependencies.turns.require(turnId)
      if (TERMINAL_STATES.includes(turn.state)) return undefined
      if (!ACTIVE_STATES.includes(turn.state)) {
        throw new Error(`Turn is not active and cannot accept Agent events: ${turnId}`)
      }
      const validatedEvent = AgentEventSchema.parse(sanitizeAgentEvent(event))
      assertAgentEventOwnership(turn, validatedEvent)
      this.reserve(turn, byteLengthOfJson(event))
      const publicEvent = this.apply(turn, validatedEvent)
      if (!publicEvent) return undefined
      return this.dependencies.appendEvent(turn.sessionId, turnId, publicEvent)
    })
  }

  private reserve(turn: RuntimeTurn, bytes: number): void {
    const reserved = this.dependencies.database.prepare(`
      UPDATE turns
      SET agent_event_bytes = agent_event_bytes + ?
      WHERE id = ?
        AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
        AND agent_event_bytes + ? <= ?
    `).run(bytes, turn.id, bytes, this.dependencies.maxBytesPerTurn)
    if (Number(reserved.changes) !== 1) {
      throw new AgentEventBudgetExceededError(turn.id)
    }
  }

  private apply(turn: RuntimeTurn, event: AgentEvent): SSEEvent | undefined {
    if (event.type === 'run.status') {
      const snapshot = ActiveRunStatusSchema.parse({
        turnId: turn.id,
        updatedAt: Date.now(),
        status: event.data,
      })
      this.dependencies.database.prepare(`
        UPDATE turns SET run_status_json = ? WHERE id = ?
      `).run(JSON.stringify(snapshot), turn.id)
      return event
    }
    if (event.type === 'run.diagnostic') {
      this.dependencies.database.prepare(`
        INSERT INTO run_diagnostics (
          session_id, turn_id, data_json, occurred_at, trace_id, span_id
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        turn.sessionId,
        turn.id,
        JSON.stringify(event.data),
        event.data.occurredAt,
        turn.traceId ?? null,
        turn.rootSpanId ?? null,
      )
      return undefined
    }
    if (event.type === 'part.upsert') {
      const workspacePath = this.dependencies.sessions.requireRecord(turn.sessionId).workspacePath
      const projected = projectAgentPart(event.data.part, workspacePath)
      const part = projected.type === 'tool'
        ? this.dependencies.messages.reconcileToolPart(turn, projected)
        : projected
      this.dependencies.messages.updateAssistantPart(turn, event.data.messageId, part)
      return { ...event, data: { ...event.data, part } }
    }
    if (event.type === 'part.delta') {
      this.dependencies.messages.appendAssistantDelta(
        turn,
        event.data.messageId,
        event.data.partId,
        event.data.field,
        event.data.delta,
      )
      return event
    }
    if (event.type === 'canvas.page_generating' || event.type === 'canvas.page_generated') {
      const frame = this.dependencies.canvasGenerations.applyFrameEvent(
        turn,
        normalizeCanvasEvent(event),
      )
      return frame ? { type: 'canvas.frame.upsert', data: { frame } } : undefined
    }
    if (event.type === 'error' && event.data.scope === 'tool') {
      const error = this.dependencies.messages.applyToolError(
        turn,
        event.data.toolUseId,
        event.data.error,
      )
      return { ...event, data: { ...event.data, error } }
    }
    return event
  }
}
