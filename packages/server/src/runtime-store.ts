import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { relativePathWithinRoot } from '@design-agent/agent-core'
import {
  AskUserQuestionItemsSchema,
  ActiveRunStatusSchema,
  AgentEventSchema,
  CanvasProjectRevisionSchema,
  CanvasFrameSchema,
  CanvasGenerationBatchSchema,
  CanvasGenerationIntentSchema,
  CanvasMutationCommandSchema,
  CanvasOperationResultSchema,
  CanvasSectionSchema,
  ChatSessionSchema,
  MessageSchema,
  AppErrorCodeSchema,
  PartSchema,
  PUBLIC_TOOL_INPUT_KEYS,
  PublicToolInputSchema,
  RUNTIME_PROTOCOL_LIMITS,
  PendingQuestionSchema,
  RunDiagnosticDataSchema,
  RuntimeEventSchema,
  SSEEventSchema,
  TurnIntentSchema,
  TurnSchema,
  ToolErrorBodySchema,
  mergeToolErrorState,
  messageForCode,
  type AgentEvent,
  type AgentPart,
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
  type Message,
  type MessageOutcome,
  type Part,
  type PendingQuestion,
  type QuestionAnswer,
  type RecoveryMode,
  type RunDiagnosticData,
  type RuntimeEvent,
  type SessionBootstrap,
  type SSEEvent,
  type SessionResultReason,
  type Turn,
  type TurnIntent,
  type TurnState,
  type ToolErrorBody,
  type UserMessage,
} from '@design-agent/shared'
import {
  RuntimeStopReasonSchema,
  RuntimeTurnFailureSchema,
  RuntimeTurnSchema,
  type RuntimeAnsweredQuestion,
  type RuntimeSessionRecord,
  type RuntimeStopReason,
  type RuntimeTurn,
} from './runtime-records.js'
import {
  publicRuntimeFailureMessage,
  recoveryModeForResult,
} from './runtime-terminal-policy.js'
import { RESTART_CONTEXT_LIMITS } from './runtime-context-limits.js'
import {
  preferExplicitToolError,
  preferSpecificToolError,
  projectPublicToolError,
} from './tool-error-projection.js'
import {
  agentTaskSelectionFor,
  sameAgentTaskKind,
  type AgentTaskSelection,
} from './agent-task-selection.js'
import { planCanvasGenerationTargets } from './canvas-generation-targets.js'
import {
  CanvasOperationConflictError,
  planCanvasOperation,
  type CanvasProjectionPatch,
} from './canvas-operations.js'

const ACTIVE_STATES: readonly TurnState[] = [
  'starting',
  'running',
  'waiting_for_user',
  'stopping',
]

const TERMINAL_STATES: readonly TurnState[] = [
  'succeeded',
  'cancelled',
  'failed',
  'interrupted',
]

const DEFAULT_EVENT_RETENTION_COUNT = 10_000
const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5_000
const DEFAULT_MAX_QUEUED_TURNS_PER_SESSION = 32
const DEFAULT_MAX_QUEUED_INTENT_BYTES = 256 * 1024
const DEFAULT_MAX_QUEUED_BYTES_PER_SESSION = 2 * 1024 * 1024
const DEFAULT_MAX_AGENT_EVENT_BYTES_PER_TURN = 8 * 1024 * 1024
const RUNTIME_SCHEMA_VERSION = 8
const DEFAULT_SESSION_TITLE = '新建设计'
const GENERATED_SESSION_TITLE_CHARACTERS = 24

export interface RuntimeStoreOptions {
  busyTimeoutMs?: number
  eventRetentionCount?: number
  maxQueuedTurnsPerSession?: number
  maxQueuedIntentBytes?: number
  maxQueuedBytesPerSession?: number
  maxAgentEventBytesPerTurn?: number
}

export interface AgentTaskContextWindow {
  turns: RuntimeTurn[]
  answeredQuestions: RuntimeAnsweredQuestion[]
  truncated: boolean
}

export class AgentEventBudgetExceededError extends Error {
  constructor(readonly turnId: string) {
    super(`Agent event ingress limit exceeded for turn: ${turnId}`)
    this.name = 'AgentEventBudgetExceededError'
  }
}

type ResolvedRuntimeStoreOptions = Required<RuntimeStoreOptions>

export type EventCursorStatus =
  | { replayable: true; cursor: number }
  | {
      replayable: false
      cursor: number
      reason: 'cursor_expired' | 'cursor_ahead'
    }

type SessionRow = {
  id: string
  title: string
  title_is_auto: number
  created_at: number
  updated_at: number
  workspace_path: string
  design_library_id: string | null
  design_skill_id: string | null
  last_event_seq: number
  next_admission_seq: number
}

type TurnRow = {
  id: string
  session_id: string
  admission_seq: number
  predecessor_turn_id: string | null
  request_id: string
  intent_json: string
  state: TurnState
  stop_reason: RuntimeStopReason | null
  user_message_id: string | null
  assistant_message_id: string
  provider_session_id: string | null
  trace_id: string | null
  root_span_id: string | null
  recovery_mode: RecoveryMode
  failure_json: string | null
  result_reason: SessionResultReason | null
  agent_event_bytes: number
  run_status_json: string | null
  created_at: number
  started_at: number | null
  completed_at: number | null
}

type MessageRow = {
  id: string
  session_id: string
  turn_id: string
  role: Message['role']
  body_json: string
}

type CanvasOperationRow = {
  operation_id: string
  session_id: string
  sequence: number
  state: 'applied' | 'undone' | 'discarded'
  body_json: string
  created_at: number
}

const CanvasProjectionPatchSchema = z.object({
  frames: z.array(z.object({
    id: z.string().uuid(),
    value: CanvasFrameSchema.nullable(),
  }).strict()),
  sections: z.array(z.object({
    id: z.string().uuid(),
    value: CanvasSectionSchema.nullable(),
  }).strict()),
}).strict()

const CanvasOperationRecordSchema = z.object({
  operationId: z.string().uuid(),
  sessionId: z.string().uuid(),
  requestId: z.string().uuid(),
  command: CanvasMutationCommandSchema,
  before: CanvasProjectionPatchSchema,
  after: CanvasProjectionPatchSchema,
  frameIds: z.array(z.string().uuid()),
  sectionIds: z.array(z.string().uuid()),
  createdAt: z.number().int().nonnegative(),
}).strict()
type CanvasOperationRecord = z.infer<typeof CanvasOperationRecordSchema>

type QuestionRow = {
  id: string
  session_id: string
  turn_id: string
  items_json: string
  status: 'pending' | 'answered' | 'closed'
  answers_json: string | null
  expires_at: number
}

type EventRow = {
  seq: number
  session_id: string
  turn_id: string | null
  type: SSEEvent['type']
  data_json: string
  occurred_at: number
}

type RunDiagnosticRow = {
  id: number
  session_id: string
  turn_id: string
  data_json: string
  occurred_at: number
  trace_id: string | null
  span_id: string | null
}

export interface RunDiagnosticRecord {
  id: number
  sessionId: string
  turnId: string
  occurredAt: number
  traceId?: string
  spanId?: string
  diagnostic: RunDiagnosticData
}

type MessagePartChunkRow = {
  part_id: string
  field: 'text' | 'reasoning'
  delta: string
}

type ToolErrorRow = {
  tool_use_id: string
  body_json: string
}

type CanvasProjectionRow = {
  body_json: string
}

type CanvasEvent = Extract<
  AgentEvent,
  { type: 'canvas.page_generating' | 'canvas.page_generated' }
>

type ToolStateStatus = Extract<Part, { type: 'tool' }>['state']['status']

const TOOL_STATE_TRANSITIONS: Record<ToolStateStatus, ReadonlySet<ToolStateStatus>> = {
  pending: new Set(['pending', 'running', 'completed', 'error', 'stopped']),
  running: new Set(['running', 'completed', 'error', 'stopped']),
  completed: new Set(['completed']),
  error: new Set(['error']),
  stopped: new Set(['stopped']),
}

type QuestionStoppingCloseReason = Exclude<
  Extract<RuntimeEvent, { type: 'ask_user_question.closed' }>['data']['reason'],
  'answered'
>

const QUESTION_STOP_REASONS: Record<QuestionStoppingCloseReason, RuntimeStopReason> = {
  cancelled: 'user',
  timeout: 'question_timeout',
  superseded: 'superseded',
}

const RUNTIME_STOP_REASON_SQL_VALUES = RuntimeStopReasonSchema.options
  .map((reason) => `'${reason}'`)
  .join(', ')

export interface AdmitTurnInput {
  sessionId: string
  requestId: string
  intent: TurnIntent
}

export interface FinishTurnInput {
  state: Extract<TurnState, 'succeeded' | 'cancelled' | 'failed' | 'interrupted'>
  providerSessionId?: string | null
  recoveryMode: RecoveryMode
  resultReason: SessionResultReason
  summary?: string
  failure?: RuntimeTurn['failure']
}

export type RuntimeAdmissionErrorCode =
  | 'REQUEST_ID_CONFLICT'
  | 'INVALID_RECOVERY_SOURCE'
  | 'INVALID_STEER_CONTEXT'
  | 'INVALID_CANVAS_ATTACHMENT'
  | 'QUEUE_CAPACITY_EXCEEDED'
  | 'INTENT_TOO_LARGE'

export class RuntimeAdmissionError extends Error {
  constructor(
    readonly code: RuntimeAdmissionErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RuntimeAdmissionError'
  }
}

export class RuntimeStore {
  private readonly database: DatabaseSync
  private readonly options: ResolvedRuntimeStoreOptions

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
      this.migrateSchema()
    } catch (error) {
      this.database.close()
      throw error
    }
  }

  close(): void {
    this.database.close()
  }

  createSession(input: { id?: string; title?: string; workspacePath: string }): ChatSession {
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
    return this.requireSession(id)
  }

  getSession(id: string): ChatSession | undefined {
    const row = this.getSessionRow(id)
    return row ? this.toPublicSession(row) : undefined
  }

  requireSession(id: string): ChatSession {
    const session = this.getSession(id)
    if (!session) throw new Error(`Session not found: ${id}`)
    return session
  }

  listSessions(): ChatSession[] {
    const rows = this.database.prepare(`
      SELECT * FROM sessions ORDER BY updated_at DESC, rowid DESC
    `).all() as SessionRow[]
    return rows.map((row) => this.toPublicSession(row))
  }

  getSessionRecord(id: string): RuntimeSessionRecord | undefined {
    const row = this.getSessionRow(id)
    return row ? this.toSession(row) : undefined
  }

  requireSessionRecord(id: string): RuntimeSessionRecord {
    const session = this.getSessionRecord(id)
    if (!session) throw new Error(`Session not found: ${id}`)
    return session
  }

  listSessionRecords(): RuntimeSessionRecord[] {
    const rows = this.database.prepare(`
      SELECT * FROM sessions ORDER BY updated_at DESC, rowid DESC
    `).all() as SessionRow[]
    return rows.map((row) => this.toSession(row))
  }

  updateSession(
    id: string,
    patch: { title?: string; designLibrary?: string | null; designSkillId?: string | null },
  ): ChatSession | undefined {
    const currentRow = this.getSessionRow(id)
    if (!currentRow) return undefined
    const current = this.toPublicSession(currentRow)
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
    return this.requireSession(id)
  }

  deleteSession(id: string): boolean {
    return Number(this.database.prepare('DELETE FROM sessions WHERE id = ?').run(id).changes) > 0
  }

  admitTurn(input: AdmitTurnInput): { turn: RuntimeTurn; admitted: boolean } {
    return this.transaction(() => {
      const session = this.requireSession(input.sessionId)
      const intent = TurnIntentSchema.parse(input.intent)
      const existing = this.findTurnByRequest(input.sessionId, input.requestId)
      if (existing) {
        if (JSON.stringify(existing.intent) !== JSON.stringify(intent)) {
          throw new RuntimeAdmissionError(
            'REQUEST_ID_CONFLICT',
            'requestId is already associated with a different intent',
          )
        }
        return { turn: existing, admitted: false }
      }
      this.assertSteerContext(input.sessionId, intent)
      this.assertRecoverySource(input.sessionId, intent)
      this.assertCanvasAttachments(input.sessionId, intent)
      const intentJson = JSON.stringify(intent)
      this.assertQueueCapacity(input.sessionId, intentJson)

      const now = Date.now()
      const turnId = randomUUID()
      const userMessageId = intent.type === 'recover' ? undefined : randomUUID()
      const assistantMessageId = randomUUID()
      const predecessor = this.latestTurnRow(input.sessionId)
      const hasEarlierWork = Boolean(this.database.prepare(`
        SELECT 1 FROM turns
        WHERE session_id = ?
          AND state IN ('queued', 'starting', 'running', 'waiting_for_user', 'stopping')
        LIMIT 1
      `).get(input.sessionId))
      const sequenceRow = this.database.prepare(`
        UPDATE sessions
        SET next_admission_seq = next_admission_seq + 1
        WHERE id = ?
        RETURNING next_admission_seq
      `).get(input.sessionId) as { next_admission_seq: number } | undefined
      if (!sequenceRow) throw new Error(`Session not found: ${input.sessionId}`)

      this.database.prepare(`
        INSERT INTO turns (
          id, session_id, admission_seq, predecessor_turn_id, request_id,
          intent_json, state, user_message_id, assistant_message_id,
          recovery_mode, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, 'none', ?)
      `).run(
        turnId,
        input.sessionId,
        sequenceRow.next_admission_seq,
        predecessor?.id ?? null,
        input.requestId,
        intentJson,
        userMessageId ?? null,
        assistantMessageId,
        now,
      )

      if (intent.type === 'prompt') {
        const task = intent.task
        const nextTitle = this.sessionUsesAutoTitle(input.sessionId)
          ? generatedSessionTitle(task.prompt)
          : session.title
        this.database.prepare(`
          UPDATE sessions
          SET title = ?, title_is_auto = 0,
              design_skill_id = ?, design_library_id = ?,
              updated_at = MAX(updated_at, ?)
          WHERE id = ?
        `).run(
          nextTitle,
          task.kind === 'design' ? task.skillId : session.designSkillId ?? null,
          task.kind === 'design' ? task.designLibraryId ?? null : session.designLibrary ?? null,
          now,
          input.sessionId,
        )
      }

      if (userMessageId) {
        const canvasAttachments = canvasAttachmentsForIntent(intent)
        const message: UserMessage = {
          id: userMessageId,
          sessionId: input.sessionId,
          role: 'user',
          text: textForIntent(intent),
          createdAt: now,
          delivery: hasEarlierWork ? 'queued' : 'accepted',
          ...(canvasAttachments.length > 0 ? { canvasAttachments } : {}),
        }
        this.putMessage(turnId, message)
        this.appendEvent(input.sessionId, turnId, {
          type: 'message.upsert',
          data: { message },
        })
      }

      const admittedRow = this.database.prepare('SELECT * FROM turns WHERE id = ?')
        .get(turnId) as TurnRow | undefined
      if (
        intent.type !== 'recover'
        && admittedRow
        && this.agentTaskSelectionForTurnRow(admittedRow).taskKind === 'design'
      ) {
        const generation: CanvasGenerationBatch = {
          generationId: randomUUID(),
          sessionId: input.sessionId,
          turnId,
          canvasRevision: this.canvasSnapshotRevision(input.sessionId),
          state: 'planning',
          attachments: canvasAttachmentsForIntent(intent),
          createdAt: now,
        }
        this.putCanvasGeneration(generation)
        this.appendEvent(input.sessionId, turnId, {
          type: 'canvas.generation.upsert',
          data: { generation },
        })
      }

      this.touchSession(input.sessionId, now)
      return { turn: this.requireTurn(turnId), admitted: true }
    })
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
        const user = this.getMessageForTurn(row.id, row.user_message_id, 'user')
        if (user?.role === 'user' && user.delivery === 'queued') {
          const accepted: UserMessage = { ...user, delivery: 'accepted' }
          this.putMessage(row.id, accepted)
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
      this.putMessage(row.id, assistant)
      this.appendEvent(sessionId, row.id, {
        type: 'message.upsert',
        data: { message: assistant },
      })
      this.touchSession(sessionId, now)
      return this.requireTurn(row.id)
    })
  }

  markTurnRunning(turnId: string): RuntimeTurn {
    const changed = this.database.prepare(`
      UPDATE turns SET state = 'running'
      WHERE id = ? AND state = 'starting'
    `).run(turnId)
    if (Number(changed.changes) !== 1) {
      throw new Error(`Invalid turn transition to running: ${turnId}`)
    }
    return this.requireTurn(turnId)
  }

  setTurnTraceContext(turnId: string, traceId: string, rootSpanId: string): RuntimeTurn {
    const changed = this.database.prepare(`
      UPDATE turns SET trace_id = ?, root_span_id = ?
      WHERE id = ? AND state = 'starting' AND trace_id IS NULL AND root_span_id IS NULL
    `).run(traceId, rootSpanId, turnId)
    if (Number(changed.changes) !== 1) {
      throw new Error(`Turn cannot accept trace context: ${turnId}`)
    }
    return this.requireTurn(turnId)
  }

  updateProviderSessionId(turnId: string, providerSessionId: string): RuntimeTurn {
    const changed = this.database.prepare(`
      UPDATE turns SET provider_session_id = ?
      WHERE id = ? AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
    `).run(providerSessionId, turnId)
    if (Number(changed.changes) !== 1) {
      throw new Error(`Inactive turn cannot accept provider identity: ${turnId}`)
    }
    return this.requireTurn(turnId)
  }

  markTurnStopping(turnId: string, reason: RuntimeStopReason): RuntimeTurn {
    const stopReason = RuntimeStopReasonSchema.parse(reason)
    const changed = this.database.prepare(`
      UPDATE turns
      SET state = 'stopping', stop_reason = COALESCE(stop_reason, ?)
      WHERE id = ? AND state IN ('starting', 'running', 'waiting_for_user', 'stopping')
    `).run(stopReason, turnId)
    if (Number(changed.changes) !== 1) {
      throw new Error(`Invalid turn transition to stopping: ${turnId}`)
    }
    return this.requireTurn(turnId)
  }

  activeTurn(sessionId: string): RuntimeTurn | undefined {
    const placeholders = ACTIVE_STATES.map(() => '?').join(', ')
    const row = this.database.prepare(`
      SELECT * FROM turns WHERE session_id = ? AND state IN (${placeholders})
    ORDER BY admission_seq DESC LIMIT 1
    `).get(sessionId, ...ACTIVE_STATES) as TurnRow | undefined
    return row ? this.toTurn(row) : undefined
  }

  getTurn(turnId: string): RuntimeTurn | undefined {
    const row = this.database.prepare('SELECT * FROM turns WHERE id = ?').get(turnId) as TurnRow | undefined
    return row ? this.toTurn(row) : undefined
  }

  turnsForSession(sessionId: string): RuntimeTurn[] {
    const rows = this.database.prepare(`
      SELECT * FROM turns WHERE session_id = ? ORDER BY admission_seq
    `).all(sessionId) as TurnRow[]
    return rows.map((row) => this.toTurn(row))
  }

  agentTaskContextForTurn(turnId: string, maxTurns: number): AgentTaskContextWindow {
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
      const turn = this.requireTurn(turnId)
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
        turns: selectedRows.map((row) => this.toTurn(row)),
        answeredQuestions: questionRows.map((row) => this.toAnsweredQuestion(row)),
        truncated,
      }
    })
  }

  requireTurn(turnId: string): RuntimeTurn {
    const turn = this.getTurn(turnId)
    if (!turn) throw new Error(`Turn not found: ${turnId}`)
    return turn
  }

  getPublicTurn(turnId: string): Turn | undefined {
    const turn = this.getTurn(turnId)
    return turn ? toPublicTurn(turn) : undefined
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

      const assistant = this.getMessageForTurn(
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
      this.compactPartChunks(assistant.id)
      this.putMessage(turnId, {
        ...assistant,
        outcome,
        summary: summary ?? assistant.summary,
        completedAt,
      })
      this.settleCanvasGenerationForTurn(current, input.state, summary, completedAt)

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
      this.closePendingQuestion(turnId, input.state === 'interrupted' ? 'superseded' : 'cancelled')
      this.touchSession(current.sessionId, completedAt)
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
    return this.transaction(() => {
      const turn = this.requireTurn(turnId)
      if (turn.state !== 'starting' && turn.state !== 'running') {
        throw new Error(`Turn no longer accepts questions: ${turnId}`)
      }
      this.closePendingQuestion(turnId, 'superseded')
      const validatedItems = AskUserQuestionItemsSchema.parse(items)
      const question: PendingQuestion = {
        id: randomUUID(),
        sessionId: turn.sessionId,
        turnId,
        items: validatedItems.map((item) => ({ ...item, id: randomUUID() })),
        expiresAt,
      }
      this.database.prepare(`
        INSERT INTO questions (
          id, session_id, turn_id, items_json, status, expires_at, created_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?)
      `).run(
        question.id,
        question.sessionId,
        question.turnId,
        JSON.stringify(question.items),
        question.expiresAt,
        Date.now(),
      )
      const waiting = this.database.prepare(`
        UPDATE turns SET state = 'waiting_for_user'
        WHERE id = ? AND state IN ('starting', 'running')
      `).run(turnId)
      if (Number(waiting.changes) !== 1) {
        throw new Error(`Turn could not enter waiting_for_user: ${turnId}`)
      }
      this.setQuestionRunStatus(turn, 'waiting_for_user')
      this.appendEvent(turn.sessionId, turnId, {
        type: 'ask_user_question',
        data: {
          questionId: question.id,
          questions: question.items,
          expiresAt,
        },
      })
      return question
    })
  }

  answerQuestion(
    questionId: string,
    answers: QuestionAnswer[],
  ): { question: PendingQuestion; sdkAnswers: string[] } | undefined {
    return this.transaction(() => {
      const row = this.database.prepare(`
        SELECT * FROM questions
        WHERE id = ? AND status = 'pending'
      `).get(questionId) as QuestionRow | undefined
      if (!row) return undefined
      const now = Date.now()
      if (row.expires_at <= now) {
        const expired = this.database.prepare(`
          UPDATE questions SET status = 'closed', closed_at = ?
          WHERE id = ? AND status = 'pending'
        `).run(now, questionId)
        if (Number(expired.changes) === 1) {
          this.stopTurnAfterQuestion(row.turn_id, 'question_timeout')
          this.appendEvent(row.session_id, row.turn_id, {
            type: 'ask_user_question.closed',
            data: { questionId, reason: 'timeout' },
          })
        }
        return undefined
      }

      const question = this.toQuestion(row)
      const orderedAnswers = validateQuestionAnswers(answers, question.items)
      if (!orderedAnswers) return undefined

      const changed = this.database.prepare(`
        UPDATE questions
        SET status = 'answered', answers_json = ?, closed_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(JSON.stringify(answers), now, questionId)
      if (Number(changed.changes) !== 1) return undefined
      const resumed = this.database.prepare(`
        UPDATE turns SET state = 'running'
        WHERE id = ? AND state = 'waiting_for_user'
      `).run(row.turn_id)
      if (Number(resumed.changes) !== 1) {
        throw new Error(`Question turn is no longer waiting for an answer: ${row.turn_id}`)
      }
      this.setQuestionRunStatus(this.requireTurn(row.turn_id), 'requesting')
      this.appendEvent(row.session_id, row.turn_id, {
        type: 'ask_user_question.closed',
        data: { questionId, reason: 'answered' },
      })
      return {
        question,
        sdkAnswers: orderedAnswers.map((values) => values.join(', ')),
      }
    })
  }

  pendingQuestion(sessionId: string): PendingQuestion | undefined {
    const row = this.database.prepare(`
      SELECT * FROM questions
      WHERE session_id = ? AND status = 'pending' AND expires_at > ?
      ORDER BY rowid DESC LIMIT 1
    `).get(sessionId, Date.now()) as QuestionRow | undefined
    return row ? this.toQuestion(row) : undefined
  }

  getQuestion(questionId: string): PendingQuestion | undefined {
    const row = this.database.prepare(`
      SELECT * FROM questions WHERE id = ? AND status = 'pending' AND expires_at > ?
    `).get(questionId, Date.now()) as QuestionRow | undefined
    return row ? this.toQuestion(row) : undefined
  }

  closeQuestion(
    questionId: string,
    reason: QuestionStoppingCloseReason,
  ): boolean {
    return this.transaction(() => {
      const row = this.database.prepare(`
        SELECT * FROM questions WHERE id = ? AND status = 'pending'
      `).get(questionId) as QuestionRow | undefined
      if (!row) return false
      const changed = this.database.prepare(`
        UPDATE questions SET status = 'closed', closed_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(Date.now(), questionId)
      if (Number(changed.changes) !== 1) return false
      this.stopTurnAfterQuestion(row.turn_id, QUESTION_STOP_REASONS[reason])
      this.appendEvent(row.session_id, row.turn_id, {
        type: 'ask_user_question.closed',
        data: { questionId, reason },
      })
      return true
    })
  }

  answeredQuestionsForSession(sessionId: string): RuntimeAnsweredQuestion[] {
    this.requireSession(sessionId)
    const rows = this.database.prepare(`
      SELECT * FROM questions
      WHERE session_id = ? AND status = 'answered' AND answers_json IS NOT NULL
      ORDER BY rowid
    `).all(sessionId) as QuestionRow[]
    return rows.map((row) => this.toAnsweredQuestion(row))
  }

  answeredQuestionsForTurn(turnId: string): RuntimeAnsweredQuestion[] {
    this.requireTurn(turnId)
    const rows = this.database.prepare(`
      SELECT * FROM questions
      WHERE turn_id = ? AND status = 'answered' AND answers_json IS NOT NULL
      ORDER BY rowid
    `).all(turnId) as QuestionRow[]
    return rows.map((row) => this.toAnsweredQuestion(row))
  }

  bootstrap(sessionId: string): SessionBootstrap {
    return this.transaction(() => {
      const session = this.requireSession(sessionId)
      const turns = (this.database.prepare(`
        SELECT * FROM turns WHERE session_id = ? ORDER BY admission_seq
      `).all(sessionId) as TurnRow[]).map((row) => toPublicTurn(this.toTurn(row)))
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
      `).all(sessionId) as MessageRow[]).map((row) => this.materializeMessage(row))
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
        session: this.toPublicSession(this.getSessionRow(sessionId)!),
        turns,
        messages,
        pendingQuestion: this.pendingQuestion(sessionId),
        ...(runStatus ? { runStatus } : {}),
        canvasFrames,
        canvasSections,
        canvasGenerations,
        cursor: this.lastSequence(sessionId),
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

  eventCursorStatus(sessionId: string, after: number): EventCursorStatus {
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

  reconcileInterruptedTurns(): RuntimeTurn[] {
    const rows = this.database.prepare(`
      SELECT * FROM turns
      WHERE state IN ('starting', 'running', 'waiting_for_user', 'stopping')
      ORDER BY session_id, admission_seq
    `).all() as TurnRow[]
    return rows.map((row) => {
      const turn = this.toTurn(row)
      return this.finishTurn(turn.id, reconciliationResultFor(turn))
    })
  }

  private migrateSchema(): void {
    const row = this.database.prepare('PRAGMA user_version').get() as { user_version: number }
    if (row.user_version === RUNTIME_SCHEMA_VERSION) return
    if (row.user_version !== 0) {
      const relation = row.user_version > RUNTIME_SCHEMA_VERSION
        ? 'newer than supported'
        : 'not supported'
      throw new Error(
        `Runtime database schema ${row.user_version} is ${relation}; expected ${RUNTIME_SCHEMA_VERSION}`,
      )
    }

    this.transaction(() => {
      this.database.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        title_is_auto INTEGER NOT NULL CHECK (title_is_auto IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        workspace_path TEXT NOT NULL,
        design_library_id TEXT,
        design_skill_id TEXT,
        last_event_seq INTEGER NOT NULL DEFAULT 0,
        next_admission_seq INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        admission_seq INTEGER NOT NULL,
        predecessor_turn_id TEXT REFERENCES turns(id),
        request_id TEXT NOT NULL,
        intent_json TEXT NOT NULL,
        state TEXT NOT NULL,
        stop_reason TEXT CHECK (
          stop_reason IS NULL
          OR stop_reason IN (${RUNTIME_STOP_REASON_SQL_VALUES})
        ),
        user_message_id TEXT,
        assistant_message_id TEXT NOT NULL,
        provider_session_id TEXT,
        trace_id TEXT,
        root_span_id TEXT,
        recovery_mode TEXT NOT NULL,
        failure_json TEXT,
        result_reason TEXT,
        agent_event_bytes INTEGER NOT NULL DEFAULT 0,
        run_status_json TEXT,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        completed_at INTEGER,
        CHECK ((state = 'stopping') = (stop_reason IS NOT NULL)),
        UNIQUE (session_id, request_id),
        UNIQUE (session_id, admission_seq)
      );

      CREATE UNIQUE INDEX turns_one_active_per_session
      ON turns(session_id)
      WHERE state IN ('starting', 'running', 'waiting_for_user', 'stopping');

      CREATE INDEX turns_session_queue
      ON turns(session_id, state, admission_seq);

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        body_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX messages_session_order
      ON messages(session_id, created_at);

      CREATE TABLE message_part_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        part_id TEXT NOT NULL,
        field TEXT NOT NULL CHECK (field IN ('text', 'reasoning')),
        delta TEXT NOT NULL
      );

      CREATE INDEX message_part_chunks_message_order
      ON message_part_chunks(message_id, id);

      CREATE TABLE tool_errors (
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        tool_use_id TEXT NOT NULL,
        body_json TEXT NOT NULL,
        PRIMARY KEY (turn_id, tool_use_id)
      );

      CREATE TABLE questions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        items_json TEXT NOT NULL,
        status TEXT NOT NULL,
        answers_json TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        closed_at INTEGER
      );

      CREATE UNIQUE INDEX questions_one_pending_per_turn
      ON questions(turn_id)
      WHERE status = 'pending';

      CREATE TABLE canvas_sections (
        section_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        body_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX canvas_sections_session_order
      ON canvas_sections(session_id, updated_at);

      CREATE TABLE generation_batches (
        generation_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        state TEXT NOT NULL,
        intent_digest TEXT,
        body_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (turn_id)
      );

      CREATE INDEX generation_batches_session_order
      ON generation_batches(session_id, created_at);

      CREATE TABLE canvas_frames (
        frame_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        generation_id TEXT REFERENCES generation_batches(generation_id),
        project_id TEXT NOT NULL,
        path TEXT,
        body_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX canvas_frames_session_order
      ON canvas_frames(session_id, updated_at);

      CREATE INDEX canvas_frames_generation
      ON canvas_frames(generation_id);

      CREATE TABLE canvas_operations (
        operation_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('applied', 'undone', 'discarded')),
        body_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (session_id, sequence)
      );

      CREATE INDEX canvas_operations_session_history
      ON canvas_operations(session_id, state, sequence);

      CREATE TABLE canvas_operation_requests (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        request_id TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, request_id)
      );

      CREATE TABLE events (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        data_json TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, seq)
      );

      CREATE INDEX events_session_type_seq
      ON events(session_id, type, seq);

      CREATE TABLE run_diagnostics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        trace_id TEXT,
        span_id TEXT
      );

      CREATE INDEX run_diagnostics_turn_order
      ON run_diagnostics(turn_id, id);
      `)
      this.database.exec(`PRAGMA user_version = ${RUNTIME_SCHEMA_VERSION}`)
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

  private findTurnByRequest(sessionId: string, requestId: string): RuntimeTurn | undefined {
    const row = this.database.prepare(`
      SELECT * FROM turns WHERE session_id = ? AND request_id = ?
    `).get(sessionId, requestId) as TurnRow | undefined
    return row ? this.toTurn(row) : undefined
  }

  private getSessionRow(sessionId: string): SessionRow | undefined {
    return this.database.prepare('SELECT * FROM sessions WHERE id = ?')
      .get(sessionId) as SessionRow | undefined
  }

  private sessionUsesAutoTitle(sessionId: string): boolean {
    return this.getSessionRow(sessionId)?.title_is_auto === 1
  }

  private latestTurnRow(sessionId: string): TurnRow | undefined {
    return this.database.prepare(`
      SELECT * FROM turns WHERE session_id = ? ORDER BY admission_seq DESC LIMIT 1
    `).get(sessionId) as TurnRow | undefined
  }

  private assertRecoverySource(sessionId: string, intent: TurnIntent): void {
    if (intent.type !== 'recover') return
    const source = this.getTurn(intent.sourceTurnId)
    const latest = this.latestTurnRow(sessionId)
    if (
      !source
      || source.sessionId !== sessionId
      || latest?.id !== source.id
      || (source.state !== 'failed' && source.state !== 'interrupted')
      || (source.recoveryMode !== 'resume' && source.recoveryMode !== 'restart_with_context')
    ) {
      throw new RuntimeAdmissionError(
        'INVALID_RECOVERY_SOURCE',
        'Recovery source must be a recoverable failed or interrupted turn in the same session',
      )
    }
  }

  private assertSteerContext(sessionId: string, intent: TurnIntent): void {
    if (intent.type !== 'steer') return
    const prompt = this.database.prepare(`
      SELECT 1 FROM turns
      WHERE session_id = ? AND json_extract(intent_json, '$.type') = 'prompt'
      LIMIT 1
    `).get(sessionId)
    if (!prompt) {
      throw new RuntimeAdmissionError(
        'INVALID_STEER_CONTEXT',
        'A steer turn requires an earlier prompt in the same session',
      )
    }
  }

  private assertQueueCapacity(sessionId: string, intentJson: string): void {
    const intentBytes = Buffer.byteLength(intentJson, 'utf8')
    if (intentBytes > this.options.maxQueuedIntentBytes) {
      throw new RuntimeAdmissionError(
        'INTENT_TOO_LARGE',
        `Turn intent exceeds ${this.options.maxQueuedIntentBytes} bytes`,
      )
    }
    const row = this.database.prepare(`
      SELECT
        COUNT(*) AS queued_count,
        COALESCE(SUM(LENGTH(CAST(intent_json AS BLOB))), 0) AS queued_bytes
      FROM turns
      WHERE session_id = ? AND state = 'queued'
    `).get(sessionId) as { queued_count: number; queued_bytes: number }
    if (
      row.queued_count >= this.options.maxQueuedTurnsPerSession
      || row.queued_bytes + intentBytes > this.options.maxQueuedBytesPerSession
    ) {
      throw new RuntimeAdmissionError(
        'QUEUE_CAPACITY_EXCEEDED',
        'Session turn queue capacity exceeded',
      )
    }
  }

  private assertCanvasAttachments(sessionId: string, intent: TurnIntent): void {
    for (const attachment of canvasAttachmentsForIntent(intent)) {
      if (attachment.kind === 'canvas_section') {
        const section = this.listCanvasSections(sessionId)
          .find((candidate) => candidate.sectionId === attachment.sectionId)
        const currentMembers = this.listCanvasFrames(sessionId).filter((frame) => (
          frame.sectionId === attachment.sectionId && frame.status !== 'archived'
        ))
        if (
          !section
          || currentMembers.length !== attachment.members.length
          || currentMembers.some((frame) => frame.status !== 'done')
          || !attachment.members.every((member) => {
          const frame = this.getCanvasFrame(sessionId, member.frameId)
          return frame?.status === 'done'
            && frame.sectionId === attachment.sectionId
            && frame.snapshotRevision === member.snapshotRevision
          })
        ) {
          throw new RuntimeAdmissionError(
            'INVALID_CANVAS_ATTACHMENT',
            'Canvas Section attachment is not available in this session',
          )
        }
        continue
      }
      const frame = this.getCanvasFrame(sessionId, attachment.frameId)
      const valid = 'snapshotRevision' in attachment
        ? frame?.status === 'done'
          && frame.snapshotRevision === attachment.snapshotRevision
        : frame?.status === 'generating'
          && frame.generationId === attachment.producingGenerationId
      if (!valid) {
        throw new RuntimeAdmissionError(
          'INVALID_CANVAS_ATTACHMENT',
          'Canvas Frame attachment is not available in this session',
        )
      }
    }
  }

  private resolveCanvasDependenciesForTurn(row: TurnRow): void {
    const generation = this.canvasGenerationForTurn(row.id)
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
      canvasRevision: this.canvasSnapshotRevision(row.session_id),
      ...(blocked && generation.state === 'planning' ? { state: 'blocked' as const } : {}),
    }
    this.putCanvasGeneration(next)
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

  private putMessage(turnId: string, message: Message): void {
    const validatedMessage = MessageSchema.parse(message)
    this.database.prepare(`
      INSERT INTO messages (id, session_id, turn_id, role, body_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET body_json = excluded.body_json
    `).run(
      validatedMessage.id,
      validatedMessage.sessionId,
      turnId,
      validatedMessage.role,
      JSON.stringify(validatedMessage),
      validatedMessage.createdAt,
    )
  }

  private getMessage(messageId: string): Message | undefined {
    const row = this.getMessageRow(messageId)
    return row ? this.materializeMessage(row) : undefined
  }

  private getMessageForTurn(
    turnId: string,
    messageId: string,
    role: Message['role'],
  ): Message | undefined {
    const row = this.database.prepare(`
      SELECT * FROM messages WHERE id = ? AND turn_id = ? AND role = ?
    `).get(messageId, turnId, role) as MessageRow | undefined
    return row ? this.materializeMessage(row) : undefined
  }

  private getMessageRow(messageId: string): MessageRow | undefined {
    return this.database.prepare(`
      SELECT * FROM messages WHERE id = ?
    `).get(messageId) as MessageRow | undefined
  }

  private storedMessage(row: MessageRow): Message {
    return MessageSchema.parse(JSON.parse(row.body_json))
  }

  private materializeMessage(row: MessageRow): Message {
    const message = this.storedMessage(row)
    if (message.role !== 'assistant') return message
    const toolErrors = this.toolErrorsForTurn(row.turn_id)
    const chunks = this.database.prepare(`
      SELECT part_id, field, delta FROM message_part_chunks
      WHERE message_id = ? ORDER BY id
    `).all(message.id) as MessagePartChunkRow[]
    if (chunks.length === 0 && toolErrors.size === 0) return message

    const parts = message.parts.map((part) => {
      if (part.type !== 'tool') return { ...part }
      const error = toolErrors.get(part.toolUseId)
      return error
        ? { ...part, state: mergeToolErrorState(part.state, error) }
        : { ...part }
    })
    const byId = new Map(parts.map((part) => [part.id, part]))
    for (const chunk of chunks) {
      const part = byId.get(chunk.part_id)
      if (!part || (part.type !== 'text' && part.type !== 'reasoning')) {
        throw new Error(`Delta chunk references a non-text part: ${chunk.part_id}`)
      }
      const expectedType = chunk.field === 'reasoning' ? 'reasoning' : 'text'
      if (part.type !== expectedType) {
        throw new Error(`Delta field conflicts with stored part type: ${chunk.part_id}`)
      }
      part.text += chunk.delta
    }
    return MessageSchema.parse({ ...message, parts })
  }

  private appendEvent(sessionId: string, turnId: string | null, event: SSEEvent): RuntimeEvent {
    const validatedEvent = SSEEventSchema.parse(event)
    const seq = this.lastSequence(sessionId) + 1
    const session = this.getSessionRow(sessionId)
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    const occurredAt = monotonicTimestamp(session.updated_at)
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
    `).run(sessionId, seq - this.options.eventRetentionCount)
    return {
      ...validatedEvent,
      seq,
      sessionId,
      ...(turnId ? { turnId } : {}),
      occurredAt,
    } as RuntimeEvent
  }

  private lastSequence(sessionId: string): number {
    const row = this.database.prepare(`
      SELECT last_event_seq FROM sessions WHERE id = ?
    `).get(sessionId) as Pick<SessionRow, 'last_event_seq'> | undefined
    if (!row) throw new Error(`Session not found: ${sessionId}`)
    return row.last_event_seq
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
        ? this.reconcileToolPart(turn, projected)
        : projected
      this.updateAssistantPart(turn, event.data.messageId, part)
      return { ...event, data: { ...event.data, part } }
    }
    if (event.type === 'part.delta') {
      this.appendAssistantDelta(
        turn,
        event.data.messageId,
        event.data.partId,
        event.data.field,
        event.data.delta,
      )
      return event
    }
    if (event.type === 'canvas.page_generating') {
      const frame = this.applyCanvasFrameEvent(turn, normalizeCanvasEvent(event))
      return frame ? { type: 'canvas.frame.upsert', data: { frame } } : undefined
    }
    if (event.type === 'canvas.page_generated') {
      const frame = this.applyCanvasFrameEvent(turn, normalizeCanvasEvent(event))
      return frame ? { type: 'canvas.frame.upsert', data: { frame } } : undefined
    }
    if (event.type === 'error' && event.data.scope === 'tool') {
      const error = this.applyToolError(turn, event.data.toolUseId, event.data.error)
      return { ...event, data: { ...event.data, error } }
    }
    return event
  }

  private setQuestionRunStatus(
    turn: RuntimeTurn,
    phase: 'waiting_for_user' | 'requesting',
  ): void {
    const now = Date.now()
    const row = this.database.prepare(`
      SELECT run_status_json FROM turns WHERE id = ?
    `).get(turn.id) as Pick<TurnRow, 'run_status_json'>
    const previous = row.run_status_json
      ? ActiveRunStatusSchema.parse(JSON.parse(row.run_status_json)).status
      : undefined
    const status = {
      phase,
      health: 'healthy' as const,
      lastTransportAt: phase === 'requesting' ? now : (previous?.lastTransportAt ?? now),
      lastProgressAt: phase === 'requesting' ? now : (previous?.lastProgressAt ?? now),
    }
    const snapshot = ActiveRunStatusSchema.parse({
      turnId: turn.id,
      updatedAt: now,
      status,
    })
    this.database.prepare(`
      UPDATE turns SET run_status_json = ? WHERE id = ?
    `).run(JSON.stringify(snapshot), turn.id)
    this.appendEvent(turn.sessionId, turn.id, { type: 'run.status', data: status })
  }

  private applyToolError(
    turn: RuntimeTurn,
    toolUseId: string,
    error: ToolErrorBody,
  ): ToolErrorBody {
    const resolved = preferExplicitToolError(
      this.getToolError(turn.id, toolUseId),
      error,
    )
    this.putToolError(turn.id, toolUseId, resolved)
    const assistant = this.requireStoredAssistantMessage(turn, turn.assistantMessageId)
    let changed = false
    const parts = assistant.parts.map((part) => {
      if (part.type !== 'tool' || part.toolUseId !== toolUseId) return part
      changed = true
      return { ...part, state: mergeToolErrorState(part.state, resolved) }
    })
    if (changed) this.putMessage(turn.id, { ...assistant, parts })
    return resolved
  }

  private reconcileToolPart(
    turn: RuntimeTurn,
    part: Extract<Part, { type: 'tool' }>,
  ): Extract<Part, { type: 'tool' }> {
    const current = this.getToolError(turn.id, part.toolUseId)
    if (part.state.status !== 'error') {
      return current
        ? { ...part, state: mergeToolErrorState(part.state, current) }
        : part
    }
    const inferred: ToolErrorBody = {
        v: 1,
        code: part.state.code,
        message: part.state.error,
        ...(part.state.attempt !== undefined ? { attempt: part.state.attempt } : {}),
      }
    const error = preferSpecificToolError(current, inferred)
    this.putToolError(turn.id, part.toolUseId, error)
    return { ...part, state: mergeToolErrorState(part.state, error) }
  }

  private getToolError(turnId: string, toolUseId: string): ToolErrorBody | undefined {
    const row = this.database.prepare(`
      SELECT body_json FROM tool_errors WHERE turn_id = ? AND tool_use_id = ?
    `).get(turnId, toolUseId) as { body_json: string } | undefined
    return row ? ToolErrorBodySchema.parse(JSON.parse(row.body_json)) : undefined
  }

  private toolErrorsForTurn(turnId: string): Map<string, ToolErrorBody> {
    const rows = this.database.prepare(`
      SELECT tool_use_id, body_json FROM tool_errors WHERE turn_id = ?
    `).all(turnId) as ToolErrorRow[]
    return new Map(rows.map((row) => [
      row.tool_use_id,
      ToolErrorBodySchema.parse(JSON.parse(row.body_json)),
    ]))
  }

  private putToolError(turnId: string, toolUseId: string, error: ToolErrorBody): void {
    const validated = ToolErrorBodySchema.parse(error)
    this.database.prepare(`
      INSERT INTO tool_errors (turn_id, tool_use_id, body_json)
      VALUES (?, ?, ?)
      ON CONFLICT(turn_id, tool_use_id) DO UPDATE SET body_json = excluded.body_json
    `).run(turnId, toolUseId, JSON.stringify(validated))
  }

  private applyCanvasFrameEvent(turn: RuntimeTurn, event: CanvasEvent): CanvasFrame | undefined {
    const generation = this.canvasGenerationForTurn(turn.id)
    const path = event.data.path
    if (!generation?.targets || !path) return undefined
    const target = generation.targets.find((candidate) => candidate.path === path)
    if (!target) return undefined
    const current = this.getCanvasFrame(turn.sessionId, target.frameId)
    if (!current || current.status === 'archived') return undefined
    const updatedAt = monotonicTimestamp(current.updatedAt)
    const frame: CanvasFrame = event.type === 'canvas.page_generated'
      ? {
          ...canvasFrameBase(current),
          title: current.title,
          path,
          status: 'done',
          snapshotRevision: event.data.revision,
          contentUrl: canvasFrameContentUrl(
            turn.sessionId,
            target.frameId,
            path,
            event.data.revision,
          ),
          ...(event.data.deviceType ? { deviceType: event.data.deviceType } : {}),
          ...(event.data.previewFrame ? { previewFrame: event.data.previewFrame } : {}),
          updatedAt,
        }
      : {
          ...canvasFrameBase(current),
          title: current.title,
          path,
          status: 'generating',
          ...(current.status === 'generating' && current.baseContentUrl
            ? { baseContentUrl: current.baseContentUrl }
            : {}),
          ...(event.data.deviceType ? { deviceType: event.data.deviceType } : {}),
          ...(event.data.previewFrame ? { previewFrame: event.data.previewFrame } : {}),
          updatedAt,
        }
    if (sameCanvasFrameProjection(current, frame)) return undefined
    this.putCanvasFrame(frame)

    const targetFrames = generation.targets.map((candidate) => (
      candidate.frameId === frame.frameId
        ? frame
        : this.getCanvasFrame(turn.sessionId, candidate.frameId)
    ))
    const nextState = targetFrames.every((candidate) => candidate?.status === 'done')
      ? 'publishing' as const
      : 'generating' as const
    if (generation.state !== nextState) {
      const nextGeneration: CanvasGenerationBatch = { ...generation, state: nextState }
      this.putCanvasGeneration(nextGeneration)
      this.appendEvent(turn.sessionId, turn.id, {
        type: 'canvas.generation.upsert',
        data: { generation: nextGeneration },
      })
    }
    return frame
  }

  private updateAssistantPart(turn: RuntimeTurn, messageId: string, part: Part): void {
    const assistant = this.requireStoredAssistantMessage(turn, messageId)
    const index = assistant.parts.findIndex((candidate) => candidate.id === part.id)
    const current = index >= 0 ? assistant.parts[index] : undefined
    if (current && current.type !== part.type) {
      throw new Error(`Part ${part.id} cannot change type from ${current.type} to ${part.type}`)
    }
    if (current?.type === 'tool' && part.type === 'tool') {
      if (current.toolUseId !== part.toolUseId || current.name !== part.name) {
        if (current.state.status !== 'pending' || part.state.status !== 'pending') {
          throw new Error(`Tool part identity cannot change: ${part.id}`)
        }
      }
      if (!TOOL_STATE_TRANSITIONS[current.state.status].has(part.state.status)) {
        throw new Error(
          `Tool part ${part.id} cannot transition from ${current.state.status} to ${part.state.status}`,
        )
      }
    }
    const parts = [...assistant.parts]
    if (index >= 0) parts[index] = part
    else parts.push(part)
    this.database.prepare(`
      DELETE FROM message_part_chunks WHERE message_id = ? AND part_id = ?
    `).run(messageId, part.id)
    this.putMessage(turn.id, { ...assistant, parts })
  }

  private appendAssistantDelta(
    turn: RuntimeTurn,
    messageId: string,
    partId: string,
    field: 'text' | 'reasoning',
    delta: string,
  ): void {
    let assistant = this.requireStoredAssistantMessage(turn, messageId)
    let part = assistant.parts.find((candidate) => candidate.id === partId)
    const expectedType = field === 'reasoning' ? 'reasoning' : 'text'
    if (part && part.type !== expectedType) {
      throw new Error(`Delta field ${field} conflicts with part ${partId} of type ${part.type}`)
    }
    if (!part) {
      const created: Part = expectedType === 'reasoning'
        ? { id: partId, type: 'reasoning', text: '' }
        : { id: partId, type: 'text', text: '' }
      this.updateAssistantPart(turn, messageId, created)
      assistant = this.requireStoredAssistantMessage(turn, messageId)
      part = assistant.parts.find((candidate) => candidate.id === partId)
    }
    if (!part || part.type !== expectedType) {
      throw new Error(`Unable to create delta part: ${partId}`)
    }
    this.database.prepare(`
      INSERT INTO message_part_chunks (message_id, part_id, field, delta)
      VALUES (?, ?, ?, ?)
    `).run(messageId, partId, field, delta)
  }

  private requireStoredAssistantMessage(
    turn: RuntimeTurn,
    messageId: string,
  ): AssistantMessage {
    const row = this.getMessageRow(messageId)
    const message = row ? this.storedMessage(row) : undefined
    if (
      message?.role !== 'assistant'
      || row?.turn_id !== turn.id
      || message.id !== turn.assistantMessageId
      || message.sessionId !== turn.sessionId
    ) {
      throw new Error(`Server-owned assistant message is missing for turn: ${turn.id}`)
    }
    return message
  }

  private compactPartChunks(messageId: string): void {
    const row = this.getMessageRow(messageId)
    if (!row) throw new Error(`Message not found while compacting chunks: ${messageId}`)
    const message = this.materializeMessage(row)
    this.putMessage(row.turn_id, message)
    this.database.prepare(`
      DELETE FROM message_part_chunks WHERE message_id = ?
    `).run(messageId)
  }

  private settleCanvasGenerationForTurn(
    turn: RuntimeTurn,
    turnState: FinishTurnInput['state'],
    summary: string | undefined,
    completedAt: number,
  ): void {
    const generation = this.canvasGenerationForTurn(turn.id)
    if (!generation) return

    const frames = (generation.targets ?? []).flatMap((target) => {
      const frame = this.getCanvasFrame(turn.sessionId, target.frameId)
      return frame ? [frame] : []
    })
    for (const current of frames) {
      if (current.status === 'done' || current.status === 'error' || current.status === 'archived') {
        continue
      }
      const frame: CanvasFrame = turnState === 'failed'
        ? {
            ...canvasFrameBase(current),
            status: 'error',
            error: (summary?.trim() || 'Canvas generation failed')
              .slice(0, RUNTIME_PROTOCOL_LIMITS.canvasErrorCharacters),
            updatedAt: monotonicTimestamp(current.updatedAt, completedAt),
          }
        : {
            ...canvasFrameBase(current),
            status: 'incomplete',
            updatedAt: monotonicTimestamp(current.updatedAt, completedAt),
          }
      this.putCanvasFrame(frame)
      this.appendEvent(turn.sessionId, turn.id, {
        type: 'canvas.frame.upsert',
        data: { frame },
      })
    }

    const completedFrames = (generation.targets ?? []).map((target) => (
      this.getCanvasFrame(turn.sessionId, target.frameId)
    ))
    const state: CanvasGenerationBatch['state'] = turnState === 'succeeded'
      && completedFrames.length > 0
      && completedFrames.every((frame) => frame?.status === 'done')
      ? 'succeeded'
      : turnState === 'cancelled' || turnState === 'interrupted'
        ? 'interrupted'
        : 'failed'
    const settled: CanvasGenerationBatch = {
      ...generation,
      state,
      completedAt,
    }
    this.putCanvasGeneration(settled)
    this.appendEvent(turn.sessionId, turn.id, {
      type: 'canvas.generation.upsert',
      data: { generation: settled },
    })
  }

  getCanvasFrame(sessionId: string, frameId: string): CanvasFrame | undefined {
    const row = this.database.prepare(`
      SELECT body_json FROM canvas_frames WHERE session_id = ? AND frame_id = ?
    `).get(sessionId, frameId) as CanvasProjectionRow | undefined
    return row ? CanvasFrameSchema.parse(JSON.parse(row.body_json)) : undefined
  }

  listCanvasFrames(sessionId: string): CanvasFrame[] {
    const rows = this.database.prepare(`
      SELECT body_json
      FROM canvas_frames
      WHERE session_id = ?
      ORDER BY CAST(json_extract(body_json, '$.createdAt') AS INTEGER), rowid
    `).all(sessionId) as CanvasProjectionRow[]
    return rows.map((row) => CanvasFrameSchema.parse(JSON.parse(row.body_json)))
  }

  listCanvasSections(sessionId: string): CanvasSection[] {
    const rows = this.database.prepare(`
      SELECT body_json
      FROM canvas_sections
      WHERE session_id = ?
      ORDER BY CAST(json_extract(body_json, '$.createdAt') AS INTEGER), rowid
    `).all(sessionId) as CanvasProjectionRow[]
    return rows.map((row) => CanvasSectionSchema.parse(JSON.parse(row.body_json)))
  }

  applyCanvasMutation(
    sessionId: string,
    requestId: string,
    commandInput: CanvasMutationCommand,
  ): CanvasOperationResult {
    return this.transaction(() => {
      this.requireSessionRecord(sessionId)
      const cached = this.canvasOperationRequestResult(sessionId, requestId)
      if (cached) return cached

      const command = CanvasMutationCommandSchema.parse(commandInput)
      const frames = this.listCanvasFrames(sessionId)
      const sections = this.listCanvasSections(sessionId)
      const latestObjectUpdate = Math.max(
        0,
        ...frames.map((frame) => frame.updatedAt),
        ...sections.map((section) => section.updatedAt),
      )
      const createdAt = monotonicTimestamp(latestObjectUpdate)
      const planned = planCanvasOperation({
        sessionId,
        command,
        frames,
        sections,
        now: createdAt,
        createId: randomUUID,
        contentUrlFor: (frameId, path, revision) => (
          canvasFrameContentUrl(sessionId, frameId, path, revision)
        ),
      })
      if (planned.before.frames.length === 0 && planned.before.sections.length === 0) {
        throw new CanvasOperationConflictError('Canvas 操作没有产生任何变更')
      }

      this.database.prepare(`
        UPDATE canvas_operations SET state = 'discarded'
        WHERE session_id = ? AND state = 'undone'
      `).run(sessionId)
      const sequence = this.nextCanvasOperationSequence(sessionId)
      const operationId = randomUUID()
      const record = CanvasOperationRecordSchema.parse({
        operationId,
        sessionId,
        requestId,
        command,
        before: planned.before,
        after: planned.after,
        frameIds: planned.frameIds,
        sectionIds: planned.sectionIds,
        createdAt,
      })
      this.applyCanvasProjectionPatch(sessionId, record.after)
      this.database.prepare(`
        INSERT INTO canvas_operations (
          operation_id, session_id, sequence, state, body_json, created_at
        ) VALUES (?, ?, ?, 'applied', ?, ?)
      `).run(operationId, sessionId, sequence, JSON.stringify(record), createdAt)
      const result = this.canvasOperationResult(record)
      this.putCanvasOperationRequestResult(sessionId, requestId, result, createdAt)
      return result
    })
  }

  applyCanvasHistory(
    sessionId: string,
    requestId: string,
    action: 'undo' | 'redo',
  ): CanvasOperationResult {
    return this.transaction(() => {
      this.requireSessionRecord(sessionId)
      const cached = this.canvasOperationRequestResult(sessionId, requestId)
      if (cached) return cached
      const row = this.database.prepare(action === 'undo'
        ? `SELECT * FROM canvas_operations
           WHERE session_id = ? AND state = 'applied'
           ORDER BY sequence DESC LIMIT 1`
        : `SELECT * FROM canvas_operations
           WHERE session_id = ? AND state = 'undone'
           ORDER BY sequence ASC LIMIT 1`)
        .get(sessionId) as CanvasOperationRow | undefined
      if (!row) {
        throw new CanvasOperationConflictError(
          action === 'undo' ? '没有可撤销的画布操作' : '没有可重做的画布操作',
        )
      }
      const record = CanvasOperationRecordSchema.parse(JSON.parse(row.body_json))
      const expected = action === 'undo' ? record.after : record.before
      const target = action === 'undo' ? record.before : record.after
      this.assertCanvasProjectionPatchCurrent(sessionId, expected)
      this.applyCanvasProjectionPatch(sessionId, target)
      this.database.prepare(`
        UPDATE canvas_operations SET state = ? WHERE operation_id = ?
      `).run(action === 'undo' ? 'undone' : 'applied', record.operationId)
      const result = this.canvasOperationResult(record)
      this.putCanvasOperationRequestResult(sessionId, requestId, result, Date.now())
      return result
    })
  }

  canvasHistoryState(sessionId: string): { canUndo: boolean; canRedo: boolean } {
    this.requireSessionRecord(sessionId)
    return this.canvasHistoryAvailability(sessionId)
  }

  listCanvasGenerations(sessionId: string): CanvasGenerationBatch[] {
    const rows = this.database.prepare(`
      SELECT body_json FROM generation_batches WHERE session_id = ? ORDER BY created_at, rowid
    `).all(sessionId) as CanvasProjectionRow[]
    return rows.map((row) => CanvasGenerationBatchSchema.parse(JSON.parse(row.body_json)))
  }

  canvasGenerationForTurn(turnId: string): CanvasGenerationBatch | undefined {
    const row = this.database.prepare(`
      SELECT body_json FROM generation_batches WHERE turn_id = ?
    `).get(turnId) as CanvasProjectionRow | undefined
    if (row) return CanvasGenerationBatchSchema.parse(JSON.parse(row.body_json))
    const turn = this.getTurn(turnId)
    return turn?.intent.type === 'recover'
      ? this.canvasGenerationForTurn(turn.intent.sourceTurnId)
      : undefined
  }

  markCanvasGenerationAwaitingConfirmation(
    turnId: string,
    intentInput: CanvasGenerationIntent,
  ): CanvasGenerationBatch {
    return this.transaction(() => {
      const generation = this.requireCanvasGenerationForTurn(turnId)
      const intent = CanvasGenerationIntentSchema.parse(intentInput)
      const intentDigest = canvasIntentDigest(intent)
      if (
        generation.intentDigest
        && (generation.intentDigest !== intentDigest || generation.state !== 'awaiting_confirmation')
      ) {
        throw new Error('Canvas generation already has a different declaration')
      }
      const next: CanvasGenerationBatch = {
        ...generation,
        state: 'awaiting_confirmation',
        intent,
        intentDigest,
      }
      this.putCanvasGeneration(next)
      this.appendEvent(next.sessionId, turnId, {
        type: 'canvas.generation.upsert',
        data: { generation: next },
      })
      return next
    })
  }

  acceptCanvasGenerationIntent(
    turnId: string,
    intentInput: CanvasGenerationIntent,
  ): CanvasGenerationManifest {
    return this.transaction(() => {
      const generation = this.requireCanvasGenerationForTurn(turnId)
      const intent = CanvasGenerationIntentSchema.parse(intentInput)
      const intentDigest = canvasIntentDigest(intent)
      if (generation.intentDigest && generation.intentDigest !== intentDigest) {
        throw new Error('Canvas generation already has a different declaration')
      }
      if (generation.targets?.length) {
        return { generationId: generation.generationId, targets: generation.targets }
      }
      if (generation.state !== 'planning' && generation.state !== 'awaiting_confirmation') {
        throw new Error(`Canvas generation cannot accept an intent in state ${generation.state}`)
      }

      const planned = planCanvasGenerationTargets({
        generationId: generation.generationId,
        sessionId: generation.sessionId,
        intent,
        existingFrames: this.listCanvasFrames(generation.sessionId),
        existingSections: this.listCanvasSections(generation.sessionId),
        now: Date.now(),
        createId: randomUUID,
      })
      const accepted: CanvasGenerationBatch = {
        ...generation,
        state: 'accepted',
        intent,
        intentDigest,
        targets: planned.targets,
      }
      this.putCanvasGeneration(accepted)
      for (const section of planned.sections) this.putCanvasSection(section)
      for (const frame of planned.frames) this.putCanvasFrame(frame)
      this.appendEvent(accepted.sessionId, turnId, {
        type: 'canvas.generation.upsert',
        data: { generation: accepted },
      })
      for (const section of planned.sections) {
        this.appendEvent(accepted.sessionId, turnId, {
          type: 'canvas.section.upsert',
          data: { section },
        })
      }
      for (const frame of planned.frames) {
        this.appendEvent(accepted.sessionId, turnId, {
          type: 'canvas.frame.upsert',
          data: { frame },
        })
      }
      return { generationId: accepted.generationId, targets: planned.targets }
    })
  }

  retryCanvasGeneration(
    generationId: string,
    retryTurnId: string,
    state: 'accepted' | 'generating',
  ): CanvasGenerationBatch {
    return this.transaction(() => {
      const generation = this.requireCanvasGeneration(generationId)
      const retryTurn = this.requireTurn(retryTurnId)
      if (retryTurn.sessionId !== generation.sessionId || retryTurn.intent.type !== 'recover') {
        throw new Error('Canvas generation retry must belong to a recovery turn in the same session')
      }
      if (generation.state !== 'failed' && generation.state !== 'interrupted') {
        throw new Error(`Canvas generation cannot retry from state ${generation.state}`)
      }
      for (const target of generation.targets ?? []) {
        const current = this.getCanvasFrame(generation.sessionId, target.frameId)
        if (!current || current.status === 'done' || current.status === 'archived') continue
        const source = current.parentFrameId
          ? this.getCanvasFrame(generation.sessionId, current.parentFrameId)
          : undefined
        const frame: CanvasFrame = {
          ...canvasFrameBase(current),
          status: 'generating',
          ...(source?.status === 'done' ? { baseContentUrl: source.contentUrl } : {}),
          updatedAt: monotonicTimestamp(current.updatedAt),
        }
        this.putCanvasFrame(frame)
        this.appendEvent(generation.sessionId, retryTurnId, {
          type: 'canvas.frame.upsert',
          data: { frame },
        })
      }
      const { completedAt: _completedAt, ...generationBase } = generation
      const retried: CanvasGenerationBatch = { ...generationBase, state }
      this.putCanvasGeneration(retried)
      this.appendEvent(generation.sessionId, retryTurnId, {
        type: 'canvas.generation.upsert',
        data: { generation: retried },
      })
      return retried
    })
  }

  markCanvasGenerationMaterialized(
    generationId: string,
    eventTurnId?: string,
  ): CanvasGenerationBatch {
    return this.updateCanvasGenerationState(generationId, 'generating', eventTurnId)
  }

  failCanvasGeneration(
    generationId: string,
    reason: string,
    eventTurnId?: string,
  ): CanvasGenerationBatch {
    return this.transaction(() => {
      const generation = this.requireCanvasGeneration(generationId)
      const ownerTurnId = eventTurnId ?? generation.turnId
      const error = reason.trim().slice(0, RUNTIME_PROTOCOL_LIMITS.canvasErrorCharacters)
        || 'Canvas target materialization failed'
      for (const target of generation.targets ?? []) {
        const current = this.getCanvasFrame(generation.sessionId, target.frameId)
        if (!current || current.status === 'done' || current.status === 'archived') continue
        const frame: CanvasFrame = {
          ...canvasFrameBase(current),
          status: 'error',
          error,
          updatedAt: monotonicTimestamp(current.updatedAt),
        }
        this.putCanvasFrame(frame)
        this.appendEvent(generation.sessionId, ownerTurnId, {
          type: 'canvas.frame.upsert',
          data: { frame },
        })
      }
      const failed: CanvasGenerationBatch = {
        ...generation,
        state: 'failed',
        completedAt: monotonicTimestamp(generation.createdAt),
      }
      this.putCanvasGeneration(failed)
      this.appendEvent(generation.sessionId, ownerTurnId, {
        type: 'canvas.generation.upsert',
        data: { generation: failed },
      })
      return failed
    })
  }

  private requireCanvasGenerationForTurn(turnId: string): CanvasGenerationBatch {
    const generation = this.canvasGenerationForTurn(turnId)
    if (!generation) throw new Error(`Canvas generation not found for turn: ${turnId}`)
    return generation
  }

  private requireCanvasGeneration(generationId: string): CanvasGenerationBatch {
    const row = this.database.prepare(`
      SELECT body_json FROM generation_batches WHERE generation_id = ?
    `).get(generationId) as CanvasProjectionRow | undefined
    if (!row) throw new Error(`Canvas generation not found: ${generationId}`)
    return CanvasGenerationBatchSchema.parse(JSON.parse(row.body_json))
  }

  private updateCanvasGenerationState(
    generationId: string,
    state: CanvasGenerationBatch['state'],
    eventTurnId?: string,
  ): CanvasGenerationBatch {
    return this.transaction(() => {
      const current = this.requireCanvasGeneration(generationId)
      const generation: CanvasGenerationBatch = { ...current, state }
      this.putCanvasGeneration(generation)
      this.appendEvent(generation.sessionId, eventTurnId ?? generation.turnId, {
        type: 'canvas.generation.upsert',
        data: { generation },
      })
      return generation
    })
  }

  private applyCanvasProjectionPatch(sessionId: string, patchInput: CanvasProjectionPatch): void {
    const patch = CanvasProjectionPatchSchema.parse(patchInput)
    for (const { value } of patch.sections) {
      if (!value) continue
      if (value.sessionId !== sessionId) throw new Error('Canvas Section session mismatch')
      this.putCanvasSection(value)
      this.appendEvent(sessionId, null, {
        type: 'canvas.section.upsert',
        data: { section: value },
      })
    }
    for (const { value } of patch.frames) {
      if (!value) continue
      if (value.sessionId !== sessionId) throw new Error('Canvas Frame session mismatch')
      this.putCanvasFrame(value)
      this.appendEvent(sessionId, null, {
        type: 'canvas.frame.upsert',
        data: { frame: value },
      })
    }
    for (const { id, value } of patch.frames) {
      if (value) continue
      this.database.prepare(`
        DELETE FROM canvas_frames WHERE session_id = ? AND frame_id = ?
      `).run(sessionId, id)
      this.appendEvent(sessionId, null, {
        type: 'canvas.frame.remove',
        data: { frameId: id },
      })
    }
    for (const { id, value } of patch.sections) {
      if (value) continue
      this.database.prepare(`
        DELETE FROM canvas_sections WHERE session_id = ? AND section_id = ?
      `).run(sessionId, id)
      this.appendEvent(sessionId, null, {
        type: 'canvas.section.remove',
        data: { sectionId: id },
      })
    }
  }

  private assertCanvasProjectionPatchCurrent(
    sessionId: string,
    expectedInput: CanvasProjectionPatch,
  ): void {
    const expected = CanvasProjectionPatchSchema.parse(expectedInput)
    for (const item of expected.frames) {
      const current = this.getCanvasFrame(sessionId, item.id) ?? null
      if (!isDeepStrictEqual(current, item.value)) {
        throw new CanvasOperationConflictError('Frame 已被后续操作更新，无法安全撤销')
      }
    }
    const currentSections = new Map(
      this.listCanvasSections(sessionId).map((section) => [section.sectionId, section]),
    )
    for (const item of expected.sections) {
      const current = currentSections.get(item.id) ?? null
      if (!isDeepStrictEqual(current, item.value)) {
        throw new CanvasOperationConflictError('分组已被后续操作更新，无法安全撤销')
      }
    }
  }

  private nextCanvasOperationSequence(sessionId: string): number {
    const row = this.database.prepare(`
      SELECT COALESCE(MAX(sequence), 0) AS sequence
      FROM canvas_operations WHERE session_id = ?
    `).get(sessionId) as { sequence: number }
    return row.sequence + 1
  }

  private canvasOperationResult(record: CanvasOperationRecord): CanvasOperationResult {
    const { canUndo, canRedo } = this.canvasHistoryAvailability(record.sessionId)
    return CanvasOperationResultSchema.parse({
      ok: true,
      operationId: record.operationId,
      frameIds: record.frameIds,
      sectionIds: record.sectionIds,
      canUndo,
      canRedo,
    })
  }

  private canvasHistoryAvailability(sessionId: string): { canUndo: boolean; canRedo: boolean } {
    const canUndo = Boolean(this.database.prepare(`
      SELECT 1 FROM canvas_operations
      WHERE session_id = ? AND state = 'applied' LIMIT 1
    `).get(sessionId))
    const canRedo = Boolean(this.database.prepare(`
      SELECT 1 FROM canvas_operations
      WHERE session_id = ? AND state = 'undone' LIMIT 1
    `).get(sessionId))
    return { canUndo, canRedo }
  }

  private canvasOperationRequestResult(
    sessionId: string,
    requestId: string,
  ): CanvasOperationResult | undefined {
    const row = this.database.prepare(`
      SELECT result_json FROM canvas_operation_requests
      WHERE session_id = ? AND request_id = ?
    `).get(sessionId, requestId) as { result_json: string } | undefined
    return row
      ? CanvasOperationResultSchema.parse(JSON.parse(row.result_json))
      : undefined
  }

  private putCanvasOperationRequestResult(
    sessionId: string,
    requestId: string,
    result: CanvasOperationResult,
    createdAt: number,
  ): void {
    this.database.prepare(`
      INSERT INTO canvas_operation_requests (session_id, request_id, result_json, created_at)
      VALUES (?, ?, ?, ?)
    `).run(sessionId, requestId, JSON.stringify(result), createdAt)
  }

  private putCanvasGeneration(generation: CanvasGenerationBatch): void {
    const validated = CanvasGenerationBatchSchema.parse(generation)
    this.database.prepare(`
      INSERT INTO generation_batches (
        generation_id, session_id, turn_id, state, intent_digest, body_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(generation_id) DO UPDATE SET
        state = excluded.state,
        intent_digest = excluded.intent_digest,
        body_json = excluded.body_json
    `).run(
      validated.generationId,
      validated.sessionId,
      validated.turnId,
      validated.state,
      validated.intentDigest ?? null,
      JSON.stringify(validated),
      validated.createdAt,
    )
  }

  private putCanvasFrame(frame: CanvasFrame): void {
    const validated = CanvasFrameSchema.parse(frame)
    this.database.prepare(`
      INSERT INTO canvas_frames (
        frame_id, session_id, generation_id, project_id, path, body_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(frame_id) DO UPDATE SET
        project_id = excluded.project_id,
        path = excluded.path,
        body_json = excluded.body_json,
        updated_at = MAX(canvas_frames.updated_at, excluded.updated_at)
    `).run(
      validated.frameId,
      validated.sessionId,
      validated.generationId ?? null,
      validated.projectId,
      validated.path ?? null,
      JSON.stringify(validated),
      validated.updatedAt,
    )
  }

  private putCanvasSection(section: CanvasSection): void {
    const validated = CanvasSectionSchema.parse(section)
    this.database.prepare(`
      INSERT INTO canvas_sections (section_id, session_id, body_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(section_id) DO UPDATE SET
        body_json = excluded.body_json,
        updated_at = MAX(canvas_sections.updated_at, excluded.updated_at)
    `).run(
      validated.sectionId,
      validated.sessionId,
      JSON.stringify(validated),
      validated.updatedAt,
    )
  }

  private canvasSnapshotRevision(sessionId: string): string {
    const snapshot = {
      frames: this.listCanvasFrames(sessionId).map((frame) => ({
        frameId: frame.frameId,
        status: frame.status,
        updatedAt: frame.updatedAt,
        ...('snapshotRevision' in frame ? { snapshotRevision: frame.snapshotRevision } : {}),
      })),
      sections: this.listCanvasSections(sessionId).map((section) => ({
        sectionId: section.sectionId,
        updatedAt: section.updatedAt,
      })),
    }
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
  }

  private closePendingQuestion(
    turnId: string,
    reason: Extract<RuntimeEvent, { type: 'ask_user_question.closed' }>['data']['reason'],
  ): void {
    const row = this.database.prepare(`
      SELECT * FROM questions WHERE turn_id = ? AND status = 'pending' LIMIT 1
    `).get(turnId) as QuestionRow | undefined
    if (!row) return
    this.database.prepare(`
      UPDATE questions SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'pending'
    `).run(Date.now(), row.id)
    this.appendEvent(row.session_id, turnId, {
      type: 'ask_user_question.closed',
      data: { questionId: row.id, reason },
    })
  }

  private stopTurnAfterQuestion(turnId: string, reason: RuntimeStopReason): void {
    this.database.prepare(`
      UPDATE turns
      SET state = 'stopping', stop_reason = COALESCE(stop_reason, ?)
      WHERE id = ? AND state IN ('waiting_for_user', 'stopping')
    `).run(reason, turnId)
  }

  private touchSession(sessionId: string, now: number): void {
    this.database.prepare(`
      UPDATE sessions SET updated_at = MAX(updated_at, ?) WHERE id = ?
    `).run(now, sessionId)
  }

  private toTurn(row: TurnRow): RuntimeTurn {
    return RuntimeTurnSchema.parse({
      id: row.id,
      sessionId: row.session_id,
      admissionSeq: row.admission_seq,
      ...(row.predecessor_turn_id ? { predecessorTurnId: row.predecessor_turn_id } : {}),
      requestId: row.request_id,
      intent: TurnIntentSchema.parse(JSON.parse(row.intent_json)),
      state: row.state,
      ...(row.stop_reason ? { stopReason: row.stop_reason } : {}),
      ...(row.user_message_id ? { userMessageId: row.user_message_id } : {}),
      assistantMessageId: row.assistant_message_id,
      ...(row.provider_session_id ? { providerSessionId: row.provider_session_id } : {}),
      ...(row.trace_id ? { traceId: row.trace_id } : {}),
      ...(row.root_span_id ? { rootSpanId: row.root_span_id } : {}),
      recoveryMode: row.recovery_mode,
      ...(row.failure_json
        ? { failure: RuntimeTurnFailureSchema.parse(JSON.parse(row.failure_json)) }
        : {}),
      ...(row.result_reason ? { resultReason: row.result_reason } : {}),
      createdAt: row.created_at,
      ...(row.started_at !== null ? { startedAt: row.started_at } : {}),
      ...(row.completed_at !== null ? { completedAt: row.completed_at } : {}),
    })
  }

  private toQuestion(row: QuestionRow): PendingQuestion {
    return PendingQuestionSchema.parse({
      id: row.id,
      sessionId: row.session_id,
      turnId: row.turn_id,
      items: JSON.parse(row.items_json),
      expiresAt: row.expires_at,
    })
  }

  private toAnsweredQuestion(row: QuestionRow): RuntimeAnsweredQuestion {
    if (row.status !== 'answered' || !row.answers_json) {
      throw new Error(`Question is not answered: ${row.id}`)
    }
    const question = this.toQuestion(row)
    const answers = JSON.parse(row.answers_json) as unknown
    const orderedAnswers = validateQuestionAnswers(
      Array.isArray(answers) ? answers as QuestionAnswer[] : [],
      question.items,
    )
    if (!orderedAnswers) throw new Error(`Stored question answers are invalid: ${row.id}`)
    return {
      id: row.id,
      turnId: row.turn_id,
      items: question.items.map((item) => ({ id: item.id, question: item.question })),
      answers: question.items.map((item, index) => ({
        itemId: item.id,
        values: orderedAnswers[index]!,
      })),
    }
  }

  private toSession(row: SessionRow): RuntimeSessionRecord {
    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      workspacePath: row.workspace_path,
      ...(row.design_library_id ? { designLibrary: row.design_library_id } : {}),
      ...(row.design_skill_id ? { designSkillId: row.design_skill_id } : {}),
    }
  }

  private toPublicSession(row: SessionRow): ChatSession {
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

function generatedSessionTitle(prompt: string): string {
  const title = prompt.trim()
  if (title.length <= GENERATED_SESSION_TITLE_CHARACTERS) return title
  return `${title.slice(0, GENERATED_SESSION_TITLE_CHARACTERS)}...`
}

function textForIntent(intent: TurnIntent): string {
  if (intent.type === 'steer') return intent.text
  if (intent.type === 'prompt') return intent.task.prompt
  return ''
}

function canvasAttachmentsForIntent(intent: TurnIntent): CanvasAttachment[] {
  if (intent.type === 'prompt') {
    return intent.task.kind === 'design' ? intent.task.canvasAttachments ?? [] : []
  }
  return intent.type === 'steer' ? intent.canvasAttachments ?? [] : []
}

function canvasIntentDigest(intent: CanvasGenerationIntent): string {
  return createHash('sha256').update(JSON.stringify(intent)).digest('hex')
}

function byteLengthOfJson(value: unknown): number {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new Error('Agent event is not JSON serializable')
  return Buffer.byteLength(serialized, 'utf8')
}

function normalizeCanvasEvent(event: CanvasEvent): CanvasEvent {
  if (event.type === 'canvas.page_generating') {
    return event.data.path
      ? { ...event, data: { ...event.data, path: assertWorkspaceRelativePath(event.data.path) } }
      : event
  }
  const path = assertWorkspaceRelativePath(event.data.path)
  CanvasProjectRevisionSchema.parse(event.data.revision)
  return { ...event, data: { ...event.data, path } }
}

function canvasFrameContentUrl(
  sessionId: string,
  frameId: string,
  path: string,
  revision: string,
): string {
  const [, ...projectRelativeParts] = path.split('/')
  if (projectRelativeParts.length === 0) {
    throw new Error('Canvas path must include a project-relative file')
  }
  const encodedPath = projectRelativeParts.map(encodeURIComponent).join('/')
  return `/api/sessions/${encodeURIComponent(sessionId)}`
    + `/canvas/frames/${encodeURIComponent(frameId)}`
    + `/snapshots/${encodeURIComponent(revision)}/content/${encodedPath}`
}

function sanitizeAgentEvent(event: AgentEvent): unknown {
  if (event.type !== 'error') return event
  const rawError = event.data.error as unknown
  if (!rawError || typeof rawError !== 'object') return event
  const error = rawError as Record<string, unknown>
  if (event.data.scope === 'tool') {
    return {
        type: 'error',
        data: {
          scope: 'tool',
          toolUseId: event.data.toolUseId,
          error: projectPublicToolError(error),
        },
      }
  }
  const code = AppErrorCodeSchema.parse(error.code)
  return {
    type: 'error',
    data: {
      scope: 'run',
      error: { v: 1, code, message: messageForCode(code) },
    },
  }
}

function projectAgentPart(part: AgentPart, workspacePath: string): Part {
  if (part.type !== 'tool') return PartSchema.parse(part)
  const input = projectToolInput(part.state.input, workspacePath)
  const base = {
    id: part.id,
    type: part.type,
    toolUseId: part.toolUseId,
    name: part.name,
    ...(part.parentToolUseId !== undefined
      ? { parentToolUseId: part.parentToolUseId }
      : {}),
  }
  if (part.state.status === 'pending' || part.state.status === 'stopped') {
    return PartSchema.parse({ ...base, state: { status: part.state.status, input } })
  }
  if (part.state.status === 'running') {
    return PartSchema.parse({
      ...base,
      state: {
        status: part.state.status,
        input,
        ...(part.state.progress
          ? {
              progress: sanitizePublicToolText(
                part.state.progress,
                workspacePath,
                RUNTIME_PROTOCOL_LIMITS.toolProgressCharacters,
              ),
            }
          : {}),
      },
    })
  }
  if (part.state.status === 'error') {
    const error = projectPublicToolError({
      code: 'TOOL_EXECUTION_FAILED',
      message: part.state.error,
      attempt: part.state.attempt,
    })
    return PartSchema.parse({
      ...base,
      state: {
        status: part.state.status,
        input,
        code: error.code,
        error: error.message,
        ...(error.attempt !== undefined ? { attempt: error.attempt } : {}),
      },
    })
  }
  const output = publicToolOutput(part.name, part.state.output)
  return PartSchema.parse({
    ...base,
    state: {
      status: part.state.status,
      input,
      ...(output ? { output } : {}),
    },
  })
}

const PUBLIC_TOOL_PATH_KEYS = new Set(['file_path', 'path', 'output_path'])

function projectToolInput(
  input: Record<string, unknown>,
  workspacePath: string,
): Record<string, string | number | boolean | null> {
  const projected: Record<string, string | number | boolean | null> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!PUBLIC_TOOL_INPUT_KEYS.has(key)) continue
    if (typeof value === 'string') {
      const publicValue = PUBLIC_TOOL_PATH_KEYS.has(key)
        ? publicToolPath(value, workspacePath)
        : sanitizePublicToolText(
            value,
            workspacePath,
            RUNTIME_PROTOCOL_LIMITS.toolInputTextCharacters,
          )
      if (publicValue) projected[key] = publicValue
      continue
    }
    if (typeof value === 'number' && Number.isFinite(value)) projected[key] = value
    else if (typeof value === 'boolean' || value === null) projected[key] = value
  }
  return PublicToolInputSchema.parse(projected)
}

function publicToolPath(value: string, workspacePath: string): string | undefined {
  const requested = value.trim()
  if (!requested) return undefined
  const normalized = requested.replace(/\\/g, '/')
  if (normalized === '/workspace' || normalized.startsWith('/workspace/')) {
    const segments = normalized.split('/')
    if (segments.some((segment) => segment === '..')) return undefined
    return normalized.slice(0, RUNTIME_PROTOCOL_LIMITS.toolInputTextCharacters)
  }
  if (!isAbsolute(requested)) {
    return sanitizePublicToolText(
      normalized,
      workspacePath,
      RUNTIME_PROTOCOL_LIMITS.toolInputTextCharacters,
    )
  }
  const workspace = resolve(workspacePath)
  const target = resolve(requested)
  const rel = relativePublicWorkspacePath(workspace, target)
  if (rel === null) return undefined
  const suffix = rel.split(sep).join('/')
  return suffix ? `/workspace/${suffix}` : '/workspace'
}

function relativePublicWorkspacePath(workspace: string, target: string): string | null {
  if (existsSync(workspace)) return relativePathWithinRoot(workspace, target)

  // Historical projections can outlive their workspace. In that case there
  // is no filesystem object to canonicalize, so retain only strict lexical
  // descendants and never expose the original absolute path.
  const rel = relative(workspace, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
    ? rel
    : null
}

export function sanitizePublicToolText(value: string, workspacePath: string, limit: number): string {
  const workspace = resolve(workspacePath).replace(/\\/g, '/')
  let text = value.replace(/\\/g, '/')

  // Plain-text fields carry user/model prose, not path semantics. Only redact
  // unambiguous local-path forms here; typed path fields use publicToolPath().
  const protectedValues: string[] = []
  const protect = (replacement: string): string => {
    const token = `\u0000PUBLIC_TOOL_VALUE_${protectedValues.length}\u0000`
    protectedValues.push(replacement)
    return token
  }
  text = text
    .replace(/(?<![A-Za-z0-9_])file:\/\/[^\s"'`<>]*/gi, () => protect('[path]'))
    .replace(/\bhttps?:\/\/[^\s"'`<>]*/gi, (url) => protect(url))
  if (workspace !== '/') text = replaceWorkspaceRoot(text, workspace)

  text = text
    .replace(/(?<![A-Za-z0-9_])(?:[A-Za-z]:\/|\/\/)[^\s"'`<>\]}),;!?]*/g, '[path]')

  return text
    .replace(/\[\[path\]\]/g, '[path]')
    .replace(/\u0000PUBLIC_TOOL_VALUE_(\d+)\u0000/g, (_token, index: string) => (
      protectedValues[Number(index)] ?? '[path]'
    ))
    .trim()
    .slice(0, limit)
}

function replaceWorkspaceRoot(value: string, workspace: string): string {
  let result = ''
  let cursor = 0
  while (cursor < value.length) {
    const index = value.indexOf(workspace, cursor)
    if (index < 0) return result + value.slice(cursor)
    const prefix = value[index - 1]
    const suffix = value[index + workspace.length]
    const embeddedInToken = prefix !== undefined && /[A-Za-z0-9_./]/.test(prefix)
    const extendsPathSegment = suffix !== undefined
      && suffix !== '/'
      && !/[\s"'`<>\]}),;!?！？；，。]/u.test(suffix)
    if (embeddedInToken || extendsPathSegment) {
      result += value.slice(cursor, index + workspace.length)
      cursor = index + workspace.length
      continue
    }
    result += `${value.slice(cursor, index)}/workspace`
    cursor = index + workspace.length
  }
  return result
}

function publicToolOutput(toolName: string, output: unknown): string | undefined {
  if (toolName !== 'TaskCreate') return undefined
  const text = typeof output === 'string' ? output : ''
  const match = text.match(/Task\s*#(\d+)/i) || text.match(/#(\d+)/)
  return match?.[1]
    ? `Task #${match[1]}`.slice(0, RUNTIME_PROTOCOL_LIMITS.toolOutputSummaryCharacters)
    : undefined
}

function assertAgentEventOwnership(turn: RuntimeTurn, event: AgentEvent): void {
  if (event.type === 'part.upsert' || event.type === 'part.delta') {
    if (event.data.messageId !== turn.assistantMessageId) {
      throw new Error('Agent part event does not belong to the active turn')
    }
    return
  }
  if (
    event.type === 'canvas.page_generating'
    || event.type === 'canvas.page_generated'
    || event.type === 'run.status'
    || event.type === 'run.diagnostic'
    || event.type === 'error'
  ) return
}

function assertWorkspaceRelativePath(value: string): string {
  const normalized = value.replace(/^\.\//, '')
  if (
    !normalized
    || normalized.startsWith('/')
    || normalized.includes('\\')
    || normalized.includes('\0')
    || normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Canvas path must be relative to the session workspace: ${value}`)
  }
  return normalized
}

function sameCanvasFrameProjection(left: CanvasFrame, right: CanvasFrame): boolean {
  const { updatedAt: _leftUpdatedAt, ...leftProjection } = left
  const { updatedAt: _rightUpdatedAt, ...rightProjection } = right
  return isDeepStrictEqual(leftProjection, rightProjection)
}

function canvasFrameBase(frame: CanvasFrame) {
  return {
    frameId: frame.frameId,
    sessionId: frame.sessionId,
    projectId: frame.projectId,
    logicalPageId: frame.logicalPageId,
    ...(frame.sectionId ? { sectionId: frame.sectionId } : {}),
    ...(frame.parentFrameId ? { parentFrameId: frame.parentFrameId } : {}),
    ...(frame.generationId ? { generationId: frame.generationId } : {}),
    ...(frame.baseSnapshotRevision
      ? { baseSnapshotRevision: frame.baseSnapshotRevision }
      : {}),
    title: frame.title,
    ...(frame.path ? { path: frame.path } : {}),
    ...(frame.deviceType ? { deviceType: frame.deviceType } : {}),
    ...(frame.previewFrame ? { previewFrame: frame.previewFrame } : {}),
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height,
    createdAt: frame.createdAt,
    updatedAt: frame.updatedAt,
  }
}

function reconciliationResultFor(turn: RuntimeTurn): FinishTurnInput {
  const reason = turn.stopReason ?? 'shutdown'
  if (reason === 'user') {
    return {
      state: 'cancelled',
      recoveryMode: recoveryModeForResult({ state: 'cancelled' }),
      resultReason: 'user_stop',
    }
  }
  if (reason === 'question_timeout') {
    return {
      state: 'failed',
      recoveryMode: recoveryModeForResult({
        state: 'failed',
        providerSessionId: turn.providerSessionId,
        failureKind: 'question_timeout',
      }),
      resultReason: 'question_timeout',
      failure: {
        kind: 'question_timeout',
        message: publicRuntimeFailureMessage('question_timeout'),
      },
    }
  }
  return {
    state: 'interrupted',
    recoveryMode: recoveryModeForResult({
      state: 'interrupted',
      providerSessionId: turn.providerSessionId,
    }),
    resultReason: reason,
    ...(reason === 'shutdown' ? { summary: '服务重启，当前回合已中断' } : {}),
  }
}

function outcomeForState(state: FinishTurnInput['state']): MessageOutcome {
  if (state === 'succeeded') return 'ok'
  if (state === 'failed') return 'error'
  return 'aborted'
}

function publicSessionResult(row: TurnRow): ChatSession['lastResult'] {
  if (!TERMINAL_STATES.includes(row.state) || !row.result_reason || row.completed_at === null) {
    throw new Error(`Terminal session projection is incomplete: ${row.id}`)
  }
  const failure = row.failure_json
    ? RuntimeTurnFailureSchema.parse(JSON.parse(row.failure_json))
    : undefined
  const outcome: MessageOutcome = row.state === 'succeeded'
    ? 'ok'
    : row.state === 'failed'
      ? 'error'
      : 'aborted'
  return {
    outcome,
    reason: row.result_reason,
    ...(failure?.message ? { message: failure.message } : {}),
    completedAt: row.completed_at,
  }
}

function toPublicTurn(turn: RuntimeTurn): Turn {
  const base = {
    id: turn.id,
    sessionId: turn.sessionId,
    state: turn.state,
    recoveryMode: turn.recoveryMode,
    createdAt: turn.createdAt,
  }
  if (turn.state === 'queued') return TurnSchema.parse(base)
  if (turn.startedAt === undefined) throw new Error(`Started turn is missing startedAt: ${turn.id}`)
  const started = { ...base, startedAt: turn.startedAt }
  if (ACTIVE_STATES.includes(turn.state)) return TurnSchema.parse(started)
  if (turn.completedAt === undefined) {
    throw new Error(`Terminal turn is missing completedAt: ${turn.id}`)
  }
  const terminal = { ...started, completedAt: turn.completedAt }
  if (turn.state !== 'failed') return TurnSchema.parse(terminal)
  if (!turn.failure) throw new Error(`Failed turn is missing failure: ${turn.id}`)
  return TurnSchema.parse({
    ...terminal,
    failure: { kind: turn.failure.kind, message: turn.failure.message },
  })
}

function assertFinishTurnInput(input: FinishTurnInput): void {
  if (input.state === 'succeeded') {
    if (input.resultReason !== 'success' || input.recoveryMode !== 'none' || input.failure) {
      throw new Error('Succeeded turns require success, no recovery, and no failure')
    }
    return
  }
  if (input.state === 'cancelled') {
    if (input.resultReason !== 'user_stop' || input.recoveryMode !== 'none' || input.failure) {
      throw new Error('Cancelled turns require user_stop, no recovery, and no failure')
    }
    return
  }
  if (input.state === 'failed') {
    const failure = RuntimeTurnFailureSchema.parse(input.failure)
    if (input.resultReason !== failure.kind) {
      throw new Error('Failed turn result reason must match its failure kind')
    }
    return
  }
  if (
    input.failure
    || (input.resultReason !== 'shutdown'
      && input.resultReason !== 'superseded'
      && input.resultReason !== 'interrupted')
    || (input.recoveryMode !== 'resume' && input.recoveryMode !== 'restart_with_context')
  ) {
    throw new Error('Interrupted turn result is inconsistent')
  }
}

function monotonicTimestamp(...floors: Array<number | undefined>): number {
  return Math.max(Date.now(), ...floors.filter((value): value is number => value !== undefined))
}

function validateQuestionAnswers(
  answers: QuestionAnswer[],
  items: PendingQuestion['items'],
): string[][] | undefined {
  if (!Array.isArray(answers) || answers.length !== items.length) return undefined
  const byItem = new Map<string, string[]>()
  for (const answer of answers) {
    if (!answer || typeof answer.itemId !== 'string' || byItem.has(answer.itemId)) {
      return undefined
    }
    if (!Array.isArray(answer.values) || answer.values.length === 0) return undefined
    const values = answer.values.map((value) => typeof value === 'string' ? value.trim() : '')
    if (values.some((value) => !value) || new Set(values).size !== values.length) return undefined
    byItem.set(answer.itemId, values)
  }

  const ordered: string[][] = []
  for (const item of items) {
    const values = byItem.get(item.id)
    if (!values || (!item.multiSelect && values.length !== 1)) return undefined
    ordered.push(values)
  }
  return ordered
}
