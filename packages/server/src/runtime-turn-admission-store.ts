import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  TurnIntentSchema,
  type CanvasGenerationBatch,
  type SSEEvent,
  type TurnIntent,
  type UserMessage,
} from '@design-agent/shared'
import type { AgentTaskSelection } from './agent-task-selection.js'
import type { RuntimeCanvasGenerationStore } from './runtime-canvas-generation-store.js'
import type { RuntimeCanvasStore } from './runtime-canvas-store.js'
import { canvasAttachmentsForIntent } from './runtime-canvas-projection.js'
import type { RuntimeMessageStore } from './runtime-message-store.js'
import type { RuntimeTurn } from './runtime-records.js'
import type { RuntimeSessionStore } from './runtime-session-store.js'
import {
  generatedSessionTitle,
  textForIntent,
} from './runtime-store-policy.js'
import type { TurnRow } from './runtime-store-rows.js'
import type { RuntimeTurnStore } from './runtime-turn-store.js'

export interface AdmitTurnInput {
  sessionId: string
  requestId: string
  intent: TurnIntent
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

interface RuntimeTurnAdmissionStoreDependencies {
  database: DatabaseSync
  transaction: <T>(operation: () => T) => T
  maxQueuedTurnsPerSession: number
  maxQueuedIntentBytes: number
  maxQueuedBytesPerSession: number
  sessions: RuntimeSessionStore
  messages: RuntimeMessageStore
  canvas: RuntimeCanvasStore
  canvasGenerations: RuntimeCanvasGenerationStore
  turns: RuntimeTurnStore
  agentTaskSelectionForRow: (row: TurnRow) => AgentTaskSelection
  appendEvent: (sessionId: string, turnId: string, event: SSEEvent) => unknown
}

export class RuntimeTurnAdmissionStore {
  constructor(private readonly dependencies: RuntimeTurnAdmissionStoreDependencies) {}

  admit(input: AdmitTurnInput): { turn: RuntimeTurn; admitted: boolean } {
    return this.dependencies.transaction(() => {
      const session = this.dependencies.sessions.require(input.sessionId)
      const intent = TurnIntentSchema.parse(input.intent)
      const existing = this.findByRequest(input.sessionId, input.requestId)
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
      const hasEarlierWork = Boolean(this.dependencies.database.prepare(`
        SELECT 1 FROM turns
        WHERE session_id = ?
          AND state IN ('queued', 'starting', 'running', 'waiting_for_user', 'stopping')
        LIMIT 1
      `).get(input.sessionId))
      const sequenceRow = this.dependencies.database.prepare(`
        UPDATE sessions
        SET next_admission_seq = next_admission_seq + 1
        WHERE id = ?
        RETURNING next_admission_seq
      `).get(input.sessionId) as { next_admission_seq: number } | undefined
      if (!sequenceRow) throw new Error(`Session not found: ${input.sessionId}`)

      this.dependencies.database.prepare(`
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
        const nextTitle = this.dependencies.sessions.isAutoTitle(input.sessionId)
          ? generatedSessionTitle(task.prompt)
          : session.title
        this.dependencies.database.prepare(`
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
        this.dependencies.messages.putMessage(turnId, message)
        this.dependencies.appendEvent(input.sessionId, turnId, {
          type: 'message.upsert',
          data: { message },
        })
      }

      const admittedRow = this.dependencies.database.prepare('SELECT * FROM turns WHERE id = ?')
        .get(turnId) as TurnRow | undefined
      if (
        intent.type !== 'recover'
        && admittedRow
        && this.dependencies.agentTaskSelectionForRow(admittedRow).taskKind === 'design'
      ) {
        const generation: CanvasGenerationBatch = {
          generationId: randomUUID(),
          sessionId: input.sessionId,
          turnId,
          canvasRevision: this.dependencies.canvas.snapshotRevision(input.sessionId),
          state: 'planning',
          attachments: canvasAttachmentsForIntent(intent),
          createdAt: now,
        }
        this.dependencies.canvasGenerations.put(generation)
        this.dependencies.appendEvent(input.sessionId, turnId, {
          type: 'canvas.generation.upsert',
          data: { generation },
        })
      }

      this.dependencies.sessions.touch(input.sessionId, now)
      return { turn: this.dependencies.turns.require(turnId), admitted: true }
    })
  }

  private findByRequest(sessionId: string, requestId: string): RuntimeTurn | undefined {
    const row = this.dependencies.database.prepare(`
      SELECT * FROM turns WHERE session_id = ? AND request_id = ?
    `).get(sessionId, requestId) as TurnRow | undefined
    return row ? this.dependencies.turns.get(row.id) : undefined
  }

  private latestTurnRow(sessionId: string): TurnRow | undefined {
    return this.dependencies.database.prepare(`
      SELECT * FROM turns WHERE session_id = ? ORDER BY admission_seq DESC LIMIT 1
    `).get(sessionId) as TurnRow | undefined
  }

  private assertRecoverySource(sessionId: string, intent: TurnIntent): void {
    if (intent.type !== 'recover') return
    const source = this.dependencies.turns.get(intent.sourceTurnId)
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
    const prompt = this.dependencies.database.prepare(`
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
    if (intentBytes > this.dependencies.maxQueuedIntentBytes) {
      throw new RuntimeAdmissionError(
        'INTENT_TOO_LARGE',
        `Turn intent exceeds ${this.dependencies.maxQueuedIntentBytes} bytes`,
      )
    }
    const row = this.dependencies.database.prepare(`
      SELECT
        COUNT(*) AS queued_count,
        COALESCE(SUM(LENGTH(CAST(intent_json AS BLOB))), 0) AS queued_bytes
      FROM turns
      WHERE session_id = ? AND state = 'queued'
    `).get(sessionId) as { queued_count: number; queued_bytes: number }
    if (
      row.queued_count >= this.dependencies.maxQueuedTurnsPerSession
      || row.queued_bytes + intentBytes > this.dependencies.maxQueuedBytesPerSession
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
        const section = this.dependencies.canvas.listSections(sessionId)
          .find((candidate) => candidate.sectionId === attachment.sectionId)
        const currentMembers = this.dependencies.canvas.listFrames(sessionId).filter((frame) => (
          frame.sectionId === attachment.sectionId && frame.status !== 'archived'
        ))
        if (
          !section
          || currentMembers.length !== attachment.members.length
          || currentMembers.some((frame) => frame.status !== 'done')
          || !attachment.members.every((member) => {
            const frame = this.dependencies.canvas.getFrame(sessionId, member.frameId)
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
      const frame = this.dependencies.canvas.getFrame(sessionId, attachment.frameId)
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
}
