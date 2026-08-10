import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  ActiveRunStatusSchema,
  AgentEventSchema,
  RUNTIME_PROTOCOL_LIMITS,
  RunDiagnosticDataSchema,
  TurnIntentSchema,
  type AgentEvent,
  type AskUserQuestionItem,
  type AssistantMessage,
  type CanvasAttachment,
  type CanvasFrame,
  type CanvasGenerationBatch,
  type CanvasGenerationIntent,
  type CanvasGenerationManifest,
  type CanvasMutationCommand,
  type CanvasOperationResult,
  type CanvasSection,
  type ChatSession,
  type PendingQuestion,
  type QuestionAnswer,
  type RunDiagnosticData,
  type RuntimeEvent,
  type SessionBootstrap,
  type SSEEvent,
  type Turn,
  type UserMessage,
} from '@design-agent/shared'
import {
  type RuntimeAnsweredQuestion,
  type RuntimeSessionRecord,
  type RuntimeStopReason,
  type RuntimeTurn,
} from './runtime-records.js'
import {
  agentTaskSelectionFor,
  sameAgentTaskKind,
  type AgentTaskSelection,
} from './agent-task-selection.js'
import {
  projectAgentPart,
  sanitizeAgentEvent,
} from './runtime-public-projection.js'
import { normalizeCanvasEvent } from './runtime-canvas-projection.js'
import {
  ACTIVE_STATES,
  TERMINAL_STATES,
  assertFinishTurnInput,
  monotonicTimestamp,
  outcomeForState,
  reconciliationResultFor,
  toPublicTurn,
  type FinishTurnInput,
} from './runtime-terminal-projection.js'
import { migrateRuntimeSchema } from './runtime-schema.js'
import type {
  MessageRow,
  RunDiagnosticRow,
  TurnRow,
} from './runtime-store-rows.js'
import {
  toRuntimeTurn,
} from './runtime-store-projection.js'
import {
  assertAgentEventOwnership,
  byteLengthOfJson,
} from './runtime-store-policy.js'
import {
  RuntimeQuestionStore,
  type QuestionStoppingCloseReason,
} from './runtime-question-store.js'
import { RuntimeMessageStore } from './runtime-message-store.js'
import { RuntimeCanvasStore } from './runtime-canvas-store.js'
import { RuntimeCanvasGenerationStore } from './runtime-canvas-generation-store.js'
import { RuntimeSessionStore } from './runtime-session-store.js'
import {
  RuntimeEventStore,
  type EventCursorStatus,
} from './runtime-event-store.js'
import {
  RuntimeTurnStore,
  type AgentTaskContextWindow,
} from './runtime-turn-store.js'
import {
  RuntimeTurnAdmissionStore,
  type AdmitTurnInput,
} from './runtime-turn-admission-store.js'

export type { EventCursorStatus } from './runtime-event-store.js'
export type { AgentTaskContextWindow } from './runtime-turn-store.js'
export {
  RuntimeAdmissionError,
} from './runtime-turn-admission-store.js'
export type {
  AdmitTurnInput,
  RuntimeAdmissionErrorCode,
} from './runtime-turn-admission-store.js'

const DEFAULT_EVENT_RETENTION_COUNT = 10_000
const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5_000
const DEFAULT_MAX_QUEUED_TURNS_PER_SESSION = 32
const DEFAULT_MAX_QUEUED_INTENT_BYTES = 256 * 1024
const DEFAULT_MAX_QUEUED_BYTES_PER_SESSION = 2 * 1024 * 1024
const DEFAULT_MAX_AGENT_EVENT_BYTES_PER_TURN = 8 * 1024 * 1024
export interface RuntimeStoreOptions {
  busyTimeoutMs?: number
  eventRetentionCount?: number
  maxQueuedTurnsPerSession?: number
  maxQueuedIntentBytes?: number
  maxQueuedBytesPerSession?: number
  maxAgentEventBytesPerTurn?: number
}

export class AgentEventBudgetExceededError extends Error {
  constructor(readonly turnId: string) {
    super(`Agent event ingress limit exceeded for turn: ${turnId}`)
    this.name = 'AgentEventBudgetExceededError'
  }
}

type ResolvedRuntimeStoreOptions = Required<RuntimeStoreOptions>

export interface RunDiagnosticRecord {
  id: number
  sessionId: string
  turnId: string
  occurredAt: number
  traceId?: string
  spanId?: string
  diagnostic: RunDiagnosticData
}

export class RuntimeStore {
  private readonly database: DatabaseSync
  private readonly options: ResolvedRuntimeStoreOptions
  private readonly questions: RuntimeQuestionStore
  private readonly messages: RuntimeMessageStore
  private readonly canvas: RuntimeCanvasStore
  private readonly canvasGenerations: RuntimeCanvasGenerationStore
  private readonly sessions: RuntimeSessionStore
  private readonly events: RuntimeEventStore
  private readonly turns: RuntimeTurnStore
  private readonly admissions: RuntimeTurnAdmissionStore

  constructor(path: string, options: RuntimeStoreOptions = {}) {
    this.options = {
      busyTimeoutMs: options.busyTimeoutMs ?? DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
      eventRetentionCount: options.eventRetentionCount ?? DEFAULT_EVENT_RETENTION_COUNT,
      maxQueuedTurnsPerSession:
        options.maxQueuedTurnsPerSession ?? DEFAULT_MAX_QUEUED_TURNS_PER_SESSION,
      maxQueuedIntentBytes: options.maxQueuedIntentBytes ?? DEFAULT_MAX_QUEUED_INTENT_BYTES,
      maxQueuedBytesPerSession:
        options.maxQueuedBytesPerSession ?? DEFAULT_MAX_QUEUED_BYTES_PER_SESSION,
      maxAgentEventBytesPerTurn:
        options.maxAgentEventBytesPerTurn ?? DEFAULT_MAX_AGENT_EVENT_BYTES_PER_TURN,
    }
    for (const [name, value] of Object.entries(this.options)) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`${name} must be a positive integer`)
      }
    }
    mkdirSync(dirname(path), { recursive: true })
    this.database = new DatabaseSync(path)
    try {
      this.database.exec('PRAGMA journal_mode = WAL')
      this.database.exec('PRAGMA foreign_keys = ON')
      this.database.exec(`PRAGMA busy_timeout = ${this.options.busyTimeoutMs}`)
      this.database.exec('PRAGMA synchronous = NORMAL')
      migrateRuntimeSchema(this.database)
    } catch (error) {
      this.database.close()
      throw error
    }
    this.sessions = new RuntimeSessionStore(this.database)
    this.turns = new RuntimeTurnStore(
      this.database,
      (operation) => this.transaction(operation),
    )
    this.events = new RuntimeEventStore(
      this.database,
      this.sessions,
      this.options.eventRetentionCount,
    )
    this.messages = new RuntimeMessageStore(this.database)
    this.canvas = new RuntimeCanvasStore({
      database: this.database,
      transaction: (operation) => this.transaction(operation),
      requireSession: (sessionId) => this.requireSessionRecord(sessionId),
      appendEvent: (sessionId, turnId, event) => this.appendEvent(sessionId, turnId, event),
    })
    this.canvasGenerations = new RuntimeCanvasGenerationStore({
      database: this.database,
      canvas: this.canvas,
      transaction: (operation) => this.transaction(operation),
      getTurn: (turnId) => this.getTurn(turnId),
      requireTurn: (turnId) => this.requireTurn(turnId),
      appendEvent: (sessionId, turnId, event) => this.appendEvent(sessionId, turnId, event),
    })
    this.admissions = new RuntimeTurnAdmissionStore({
      database: this.database,
      transaction: (operation) => this.transaction(operation),
      maxQueuedTurnsPerSession: this.options.maxQueuedTurnsPerSession,
      maxQueuedIntentBytes: this.options.maxQueuedIntentBytes,
      maxQueuedBytesPerSession: this.options.maxQueuedBytesPerSession,
      sessions: this.sessions,
      messages: this.messages,
      canvas: this.canvas,
      canvasGenerations: this.canvasGenerations,
      turns: this.turns,
      agentTaskSelectionForRow: (row) => this.agentTaskSelectionForTurnRow(row),
      appendEvent: (sessionId, turnId, event) => this.appendEvent(sessionId, turnId, event),
    })
    this.questions = new RuntimeQuestionStore({
      database: this.database,
      transaction: (operation) => this.transaction(operation),
      requireTurn: (turnId) => this.requireTurn(turnId),
      requireSession: (sessionId) => this.requireSession(sessionId),
      appendEvent: (sessionId, turnId, event) => this.appendEvent(sessionId, turnId, event),
    })
  }

  close(): void {
    this.database.close()
  }

  createSession(input: { id?: string; title?: string; workspacePath: string }): ChatSession {
    return this.sessions.create(input)
  }

  getSession(id: string): ChatSession | undefined {
    return this.sessions.get(id)
  }

  requireSession(id: string): ChatSession {
    return this.sessions.require(id)
  }

  listSessions(): ChatSession[] {
    return this.sessions.list()
  }

  getSessionRecord(id: string): RuntimeSessionRecord | undefined {
    return this.sessions.getRecord(id)
  }

  requireSessionRecord(id: string): RuntimeSessionRecord {
    return this.sessions.requireRecord(id)
  }

  listSessionRecords(): RuntimeSessionRecord[] {
    return this.sessions.listRecords()
  }

  updateSession(
    id: string,
    patch: { title?: string; designLibrary?: string | null; designSkillId?: string | null },
  ): ChatSession | undefined {
    return this.sessions.update(id, patch)
  }

  deleteSession(id: string): boolean {
    return this.sessions.delete(id)
  }

  admitTurn(input: AdmitTurnInput): { turn: RuntimeTurn; admitted: boolean } {
    return this.admissions.admit(input)
  }

  claimNextTurn(sessionId: string): RuntimeTurn | undefined {
    return this.transaction(() => {
      if (this.activeTurn(sessionId)) return undefined
      const row = this.database.prepare(`
        SELECT * FROM turns
        WHERE session_id = ? AND state = 'queued'
        ORDER BY admission_seq
        LIMIT 1
      `).get(sessionId) as TurnRow | undefined
      if (!row) return undefined

      const providerSessionId = this.providerSessionIdForClaim(row)
      this.resolveCanvasDependenciesForTurn(row)
      const now = Date.now()
      const claimed = this.database.prepare(`
        UPDATE turns
        SET state = 'starting', started_at = ?, provider_session_id = ?
        WHERE id = ? AND state = 'queued'
      `).run(now, providerSessionId, row.id)
      if (Number(claimed.changes) !== 1) {
        throw new Error(`Queued turn could not be claimed: ${row.id}`)
      }

      if (row.user_message_id) {
        const user = this.messages.getMessageForTurn(row.id, row.user_message_id, 'user')
        if (user?.role === 'user' && user.delivery === 'queued') {
          const accepted: UserMessage = { ...user, delivery: 'accepted' }
          this.messages.putMessage(row.id, accepted)
          this.appendEvent(sessionId, row.id, {
            type: 'message.upsert',
            data: { message: accepted },
          })
        }
      }

      const assistant: AssistantMessage = {
        id: row.assistant_message_id,
        sessionId,
        role: 'assistant',
        parts: [],
        createdAt: now,
      }
      this.messages.putMessage(row.id, assistant)
      this.appendEvent(sessionId, row.id, {
        type: 'message.upsert',
        data: { message: assistant },
      })
      this.sessions.touch(sessionId, now)
      return this.requireTurn(row.id)
    })
  }

  markTurnRunning(turnId: string): RuntimeTurn {
    return this.turns.markRunning(turnId)
  }

  setTurnTraceContext(turnId: string, traceId: string, rootSpanId: string): RuntimeTurn {
    return this.turns.setTraceContext(turnId, traceId, rootSpanId)
  }

  updateProviderSessionId(turnId: string, providerSessionId: string): RuntimeTurn {
    return this.turns.updateProviderSessionId(turnId, providerSessionId)
  }

  markTurnStopping(turnId: string, reason: RuntimeStopReason): RuntimeTurn {
    return this.turns.markStopping(turnId, reason)
  }

  activeTurn(sessionId: string): RuntimeTurn | undefined {
    return this.turns.active(sessionId)
  }

  getTurn(turnId: string): RuntimeTurn | undefined {
    return this.turns.get(turnId)
  }

  turnsForSession(sessionId: string): RuntimeTurn[] {
    return this.turns.listForSession(sessionId)
  }

  agentTaskContextForTurn(turnId: string, maxTurns: number): AgentTaskContextWindow {
    return this.turns.contextForTurn(turnId, maxTurns)
  }

  requireTurn(turnId: string): RuntimeTurn {
    return this.turns.require(turnId)
  }

  getPublicTurn(turnId: string): Turn | undefined {
    return this.turns.getPublic(turnId)
  }

  finishTurn(turnId: string, input: FinishTurnInput): RuntimeTurn {
    return this.transaction(() => {
      const current = this.requireTurn(turnId)
      if (TERMINAL_STATES.includes(current.state)) return current
      if (!ACTIVE_STATES.includes(current.state)) {
        throw new Error(`Only an active turn can be finished: ${turnId}`)
      }
      assertFinishTurnInput(input)
      const completedAt = monotonicTimestamp(current.startedAt, current.createdAt)
      const providerSessionId = input.providerSessionId ?? current.providerSessionId ?? null
      const finished = this.database.prepare(`
        UPDATE turns
        SET state = ?, stop_reason = NULL,
            provider_session_id = ?, recovery_mode = ?, failure_json = ?,
            result_reason = ?, completed_at = ?
        WHERE id = ? AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
      `).run(
        input.state,
        providerSessionId,
        input.recoveryMode,
        input.failure ? JSON.stringify(input.failure) : null,
        input.resultReason,
        completedAt,
        turnId,
      )
      if (Number(finished.changes) !== 1) {
        throw new Error(`Active turn could not be finished: ${turnId}`)
      }

      const assistant = this.messages.getMessageForTurn(
        current.id,
        current.assistantMessageId,
        'assistant',
      )
      const outcome = outcomeForState(input.state)
      const summarySource = input.state === 'failed'
        ? input.failure?.message ?? input.summary
        : input.summary
      const summary = summarySource
        ? summarySource.slice(0, RUNTIME_PROTOCOL_LIMITS.summaryCharacters)
        : undefined
      if (assistant?.role !== 'assistant') {
        throw new Error(`Server-owned assistant message is missing for turn: ${turnId}`)
      }
      this.messages.compactPartChunks(assistant.id)
      this.messages.putMessage(turnId, {
        ...assistant,
        outcome,
        summary: summary ?? assistant.summary,
        completedAt,
      })
      this.canvasGenerations.settleForTurn(current, input.state, summary, completedAt)

      const continued = Boolean(this.database.prepare(`
        SELECT 1 FROM turns WHERE session_id = ? AND state = 'queued' LIMIT 1
      `).get(current.sessionId))
      this.appendEvent(current.sessionId, turnId, {
        type: 'turn.finish',
        data: {
          messageId: current.assistantMessageId,
          outcome,
          summary,
          ...(continued ? { continued: true } : {}),
        },
      })
      this.questions.closePendingQuestion(turnId, input.state === 'interrupted' ? 'superseded' : 'cancelled')
      this.sessions.touch(current.sessionId, completedAt)
      return this.requireTurn(turnId)
    })
  }

  recordAgentEvent(turnId: string, event: AgentEvent): RuntimeEvent | undefined {
    return this.transaction(() => {
      const turn = this.requireTurn(turnId)
      if (TERMINAL_STATES.includes(turn.state)) return undefined
      if (!ACTIVE_STATES.includes(turn.state)) {
        throw new Error(`Turn is not active and cannot accept Agent events: ${turnId}`)
      }
      const validatedEvent = AgentEventSchema.parse(sanitizeAgentEvent(event))
      assertAgentEventOwnership(turn, validatedEvent)
      this.reserveAgentEvent(turn, byteLengthOfJson(event))
      const publicEvent = this.applyAgentEvent(turn, validatedEvent)
      if (!publicEvent) return undefined
      return this.appendEvent(turn.sessionId, turnId, publicEvent)
    })
  }

  openQuestion(
    turnId: string,
    items: AskUserQuestionItem[],
    expiresAt: number,
  ): PendingQuestion {
    return this.questions.openQuestion(turnId, items, expiresAt)
  }

  answerQuestion(
    questionId: string,
    answers: QuestionAnswer[],
  ): { question: PendingQuestion; sdkAnswers: string[] } | undefined {
    return this.questions.answerQuestion(questionId, answers)
  }

  pendingQuestion(sessionId: string): PendingQuestion | undefined {
    return this.questions.pendingQuestion(sessionId)
  }

  getQuestion(questionId: string): PendingQuestion | undefined {
    return this.questions.getQuestion(questionId)
  }

  closeQuestion(questionId: string, reason: QuestionStoppingCloseReason): boolean {
    return this.questions.closeQuestion(questionId, reason)
  }

  answeredQuestionsForSession(sessionId: string): RuntimeAnsweredQuestion[] {
    return this.questions.answeredQuestionsForSession(sessionId)
  }

  answeredQuestionsForTurn(turnId: string): RuntimeAnsweredQuestion[] {
    return this.questions.answeredQuestionsForTurn(turnId)
  }

  bootstrap(sessionId: string): SessionBootstrap {
    return this.transaction(() => {
      this.requireSession(sessionId)
      const turns = (this.database.prepare(`
        SELECT * FROM turns WHERE session_id = ? ORDER BY admission_seq
      `).all(sessionId) as TurnRow[]).map((row) => toPublicTurn(toRuntimeTurn(row)))
      const messages = (this.database.prepare(`
        SELECT messages.* FROM messages
        INNER JOIN turns
          ON turns.id = messages.turn_id
          AND turns.session_id = messages.session_id
        WHERE messages.session_id = ?
        ORDER BY
          turns.admission_seq,
          CASE messages.role WHEN 'user' THEN 0 ELSE 1 END,
          messages.rowid
      `).all(sessionId) as MessageRow[]).map((row) => this.messages.materializeMessage(row))
      const canvasFrames = this.listCanvasFrames(sessionId)
      const canvasSections = this.listCanvasSections(sessionId)
      const canvasGenerations = this.listCanvasGenerations(sessionId)
      const activeStatusRow = this.database.prepare(`
        SELECT id, run_status_json FROM turns
        WHERE session_id = ?
          AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
          AND run_status_json IS NOT NULL
        ORDER BY admission_seq DESC
        LIMIT 1
      `).get(sessionId) as Pick<TurnRow, 'id' | 'run_status_json'> | undefined
      const runStatus = activeStatusRow?.run_status_json
        ? ActiveRunStatusSchema.parse(JSON.parse(activeStatusRow.run_status_json))
        : undefined
      return {
        session: this.sessions.require(sessionId),
        turns,
        messages,
        pendingQuestion: this.pendingQuestion(sessionId),
        ...(runStatus ? { runStatus } : {}),
        canvasFrames,
        canvasSections,
        canvasGenerations,
        cursor: this.events.lastSequence(sessionId),
      }
    })
  }

  diagnosticsForTurn(turnId: string): RunDiagnosticRecord[] {
    this.requireTurn(turnId)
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

  recordTelemetryDiagnostic(
    turnId: string,
    diagnostic: RunDiagnosticData,
    traceId: string,
    spanId: string,
  ): void {
    const turn = this.requireTurn(turnId)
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

  eventsAfter(sessionId: string, after: number, limit = 1_000): RuntimeEvent[] {
    return this.events.eventsAfter(sessionId, after, limit)
  }

  eventCursorStatus(sessionId: string, after: number): EventCursorStatus {
    return this.events.cursorStatus(sessionId, after)
  }

  reconcileInterruptedTurns(): RuntimeTurn[] {
    const rows = this.database.prepare(`
      SELECT * FROM turns
      WHERE state IN ('starting', 'running', 'waiting_for_user', 'stopping')
      ORDER BY session_id, admission_seq
    `).all() as TurnRow[]
    return rows.map((row) => {
      const turn = toRuntimeTurn(row)
      return this.finishTurn(turn.id, reconciliationResultFor(turn))
    })
  }

  private transaction<T>(operation: () => T): T {
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      this.database.exec('COMMIT')
      return result
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  private resolveCanvasDependenciesForTurn(row: TurnRow): void {
    const generation = this.canvasGenerations.forTurn(row.id)
    if (!generation) return
    let blocked = false
    let changed = false
    const attachments = generation.attachments.map((attachment): CanvasAttachment => {
      if (attachment.kind !== 'canvas_frame' || !('producingGenerationId' in attachment)) {
        return attachment
      }
      const frame = this.getCanvasFrame(row.session_id, attachment.frameId)
      if (
        frame?.status === 'done'
        && frame.generationId === attachment.producingGenerationId
      ) {
        changed = true
        return {
          kind: 'canvas_frame',
          frameId: frame.frameId,
          snapshotRevision: frame.snapshotRevision,
          ...(attachment.sectionId ? { sectionId: attachment.sectionId } : {}),
        }
      }
      blocked = true
      return attachment
    })
    if (!changed && !blocked) return
    const next: CanvasGenerationBatch = {
      ...generation,
      attachments,
      canvasRevision: this.canvas.snapshotRevision(row.session_id),
      ...(blocked && generation.state === 'planning' ? { state: 'blocked' as const } : {}),
    }
    this.canvasGenerations.put(next)
    this.appendEvent(row.session_id, row.id, {
      type: 'canvas.generation.upsert',
      data: { generation: next },
    })
  }

  private providerSessionIdForClaim(row: TurnRow): string | null {
    const intent = TurnIntentSchema.parse(JSON.parse(row.intent_json))
    if (!row.predecessor_turn_id) {
      if (intent.type === 'recover') {
        throw new Error(`Recovery turn has no direct predecessor: ${row.id}`)
      }
      return null
    }
    const predecessor = this.database.prepare(`
      SELECT * FROM turns WHERE id = ? AND session_id = ?
    `).get(row.predecessor_turn_id, row.session_id) as TurnRow | undefined
    if (!predecessor || !TERMINAL_STATES.includes(predecessor.state)) {
      throw new Error(`Direct predecessor has not completed: ${row.id}`)
    }
    if (intent.type === 'recover' && intent.sourceTurnId !== predecessor.id) {
      throw new Error(`Recovery source is not the direct predecessor: ${row.id}`)
    }
    if (predecessor.state === 'cancelled') return null
    if (
      !predecessor.provider_session_id
      || predecessor.recovery_mode === 'restart_with_context'
    ) return null
    if (intent.type === 'recover' && predecessor.recovery_mode !== 'resume') return null

    const selection = this.agentTaskSelectionForTurnRow(row)
    if (!sameAgentTaskKind(selection, this.agentTaskSelectionForTurnRow(predecessor))) {
      return null
    }
    const providerOrigin = this.database.prepare(`
      SELECT * FROM turns
      WHERE session_id = ? AND provider_session_id = ?
      ORDER BY admission_seq
      LIMIT 1
    `).get(row.session_id, predecessor.provider_session_id) as TurnRow | undefined
    if (
      providerOrigin
      && !sameAgentTaskKind(selection, this.agentTaskSelectionForTurnRow(providerOrigin))
    ) return null
    return predecessor.provider_session_id
  }

  private agentTaskSelectionForTurnRow(row: TurnRow): AgentTaskSelection {
    const prompt = this.database.prepare(`
      SELECT intent_json FROM turns
      WHERE session_id = ?
        AND admission_seq <= ?
        AND json_extract(intent_json, '$.type') = 'prompt'
      ORDER BY admission_seq DESC
      LIMIT 1
    `).get(row.session_id, row.admission_seq) as Pick<TurnRow, 'intent_json'> | undefined
    if (!prompt) throw new Error(`Turn has no prompt context: ${row.id}`)
    const intent = TurnIntentSchema.parse(JSON.parse(prompt.intent_json))
    if (intent.type !== 'prompt') throw new Error(`Prompt context is invalid: ${row.id}`)
    return agentTaskSelectionFor(intent.task)
  }

  private appendEvent(sessionId: string, turnId: string | null, event: SSEEvent): RuntimeEvent {
    return this.events.append(sessionId, turnId, event)
  }

  private reserveAgentEvent(turn: RuntimeTurn, bytes: number): void {
    const reserved = this.database.prepare(`
      UPDATE turns
      SET agent_event_bytes = agent_event_bytes + ?
      WHERE id = ?
        AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
        AND agent_event_bytes + ? <= ?
    `).run(bytes, turn.id, bytes, this.options.maxAgentEventBytesPerTurn)
    if (Number(reserved.changes) !== 1) {
      throw new AgentEventBudgetExceededError(turn.id)
    }
  }

  private applyAgentEvent(turn: RuntimeTurn, event: AgentEvent): SSEEvent | undefined {
    if (event.type === 'run.status') {
      const snapshot = ActiveRunStatusSchema.parse({
        turnId: turn.id,
        updatedAt: Date.now(),
        status: event.data,
      })
      this.database.prepare(`
        UPDATE turns SET run_status_json = ? WHERE id = ?
      `).run(JSON.stringify(snapshot), turn.id)
      return event
    }
    if (event.type === 'run.diagnostic') {
      this.database.prepare(`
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
      const workspacePath = this.requireSessionRecord(turn.sessionId).workspacePath
      const projected = projectAgentPart(event.data.part, workspacePath)
      const part = projected.type === 'tool'
        ? this.messages.reconcileToolPart(turn, projected)
        : projected
      this.messages.updateAssistantPart(turn, event.data.messageId, part)
      return { ...event, data: { ...event.data, part } }
    }
    if (event.type === 'part.delta') {
      this.messages.appendAssistantDelta(
        turn,
        event.data.messageId,
        event.data.partId,
        event.data.field,
        event.data.delta,
      )
      return event
    }
    if (event.type === 'canvas.page_generating') {
      const frame = this.canvasGenerations.applyFrameEvent(turn, normalizeCanvasEvent(event))
      return frame ? { type: 'canvas.frame.upsert', data: { frame } } : undefined
    }
    if (event.type === 'canvas.page_generated') {
      const frame = this.canvasGenerations.applyFrameEvent(turn, normalizeCanvasEvent(event))
      return frame ? { type: 'canvas.frame.upsert', data: { frame } } : undefined
    }
    if (event.type === 'error' && event.data.scope === 'tool') {
      const error = this.messages.applyToolError(turn, event.data.toolUseId, event.data.error)
      return { ...event, data: { ...event.data, error } }
    }
    return event
  }

  getCanvasFrame(sessionId: string, frameId: string): CanvasFrame | undefined {
    return this.canvas.getFrame(sessionId, frameId)
  }

  listCanvasFrames(sessionId: string): CanvasFrame[] {
    return this.canvas.listFrames(sessionId)
  }

  listCanvasSections(sessionId: string): CanvasSection[] {
    return this.canvas.listSections(sessionId)
  }

  applyCanvasMutation(
    sessionId: string,
    requestId: string,
    commandInput: CanvasMutationCommand,
  ): CanvasOperationResult {
    return this.canvas.applyMutation(sessionId, requestId, commandInput)
  }

  applyCanvasHistory(
    sessionId: string,
    requestId: string,
    action: 'undo' | 'redo',
  ): CanvasOperationResult {
    return this.canvas.applyHistory(sessionId, requestId, action)
  }

  canvasHistoryState(sessionId: string): { canUndo: boolean; canRedo: boolean } {
    return this.canvas.historyState(sessionId)
  }

  listCanvasGenerations(sessionId: string): CanvasGenerationBatch[] {
    return this.canvasGenerations.list(sessionId)
  }

  canvasGenerationForTurn(turnId: string): CanvasGenerationBatch | undefined {
    return this.canvasGenerations.forTurn(turnId)
  }

  markCanvasGenerationAwaitingConfirmation(
    turnId: string,
    intentInput: CanvasGenerationIntent,
  ): CanvasGenerationBatch {
    return this.canvasGenerations.markAwaitingConfirmation(turnId, intentInput)
  }

  acceptCanvasGenerationIntent(
    turnId: string,
    intentInput: CanvasGenerationIntent,
  ): CanvasGenerationManifest {
    return this.canvasGenerations.acceptIntent(turnId, intentInput)
  }

  retryCanvasGeneration(
    generationId: string,
    retryTurnId: string,
    state: 'accepted' | 'generating',
  ): CanvasGenerationBatch {
    return this.canvasGenerations.retry(generationId, retryTurnId, state)
  }

  markCanvasGenerationMaterialized(
    generationId: string,
    eventTurnId?: string,
  ): CanvasGenerationBatch {
    return this.canvasGenerations.markMaterialized(generationId, eventTurnId)
  }

  failCanvasGeneration(
    generationId: string,
    reason: string,
    eventTurnId?: string,
  ): CanvasGenerationBatch {
    return this.canvasGenerations.fail(generationId, reason, eventTurnId)
  }

}
