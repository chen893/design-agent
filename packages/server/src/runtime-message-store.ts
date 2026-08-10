import type { DatabaseSync } from 'node:sqlite'
import {
  MessageSchema,
  ToolErrorBodySchema,
  mergeToolErrorState,
  type AssistantMessage,
  type Message,
  type Part,
  type ToolErrorBody,
} from '@design-agent/shared'
import type { RuntimeTurn } from './runtime-records.js'
import type {
  MessagePartChunkRow,
  MessageRow,
  ToolErrorRow,
} from './runtime-store-rows.js'
import {
  preferExplicitToolError,
  preferSpecificToolError,
} from './tool-error-projection.js'

type ToolStateStatus = Extract<Part, { type: 'tool' }>['state']['status']

const TOOL_STATE_TRANSITIONS: Record<ToolStateStatus, ReadonlySet<ToolStateStatus>> = {
  pending: new Set(['pending', 'running', 'completed', 'error', 'stopped']),
  running: new Set(['running', 'completed', 'error', 'stopped']),
  completed: new Set(['completed']),
  error: new Set(['error']),
  stopped: new Set(['stopped']),
}

export class RuntimeMessageStore {
  constructor(private readonly database: DatabaseSync) {}

  putMessage(turnId: string, message: Message): void {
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

  getMessageForTurn(
    turnId: string,
    messageId: string,
    role: Message['role'],
  ): Message | undefined {
    const row = this.database.prepare(`
      SELECT * FROM messages WHERE id = ? AND turn_id = ? AND role = ?
    `).get(messageId, turnId, role) as MessageRow | undefined
    return row ? this.materializeMessage(row) : undefined
  }

  materializeMessage(row: MessageRow): Message {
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

  applyToolError(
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

  reconcileToolPart(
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

  updateAssistantPart(turn: RuntimeTurn, messageId: string, part: Part): void {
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

  appendAssistantDelta(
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

  compactPartChunks(messageId: string): void {
    const row = this.getMessageRow(messageId)
    if (!row) throw new Error(`Message not found while compacting chunks: ${messageId}`)
    const message = this.materializeMessage(row)
    this.putMessage(row.turn_id, message)
    this.database.prepare(`
      DELETE FROM message_part_chunks WHERE message_id = ?
    `).run(messageId)
  }

  private getMessageRow(messageId: string): MessageRow | undefined {
    return this.database.prepare(`
      SELECT * FROM messages WHERE id = ?
    `).get(messageId) as MessageRow | undefined
  }

  private storedMessage(row: MessageRow): Message {
    return MessageSchema.parse(JSON.parse(row.body_json))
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
}
