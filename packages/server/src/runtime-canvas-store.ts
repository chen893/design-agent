import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  CanvasFrameSchema,
  CanvasMutationCommandSchema,
  CanvasOperationResultSchema,
  CanvasSectionSchema,
  type CanvasFrame,
  type CanvasMutationCommand,
  type CanvasOperationResult,
  type CanvasSection,
  type SSEEvent,
} from '@design-agent/shared'
import {
  CanvasOperationConflictError,
  planCanvasOperation,
  type CanvasProjectionPatch,
} from './canvas-operations.js'
import { canvasFrameContentUrl } from './runtime-canvas-projection.js'
import { monotonicTimestamp } from './runtime-terminal-projection.js'
import type {
  CanvasOperationRow,
  CanvasProjectionRow,
} from './runtime-store-rows.js'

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

interface RuntimeCanvasStoreDependencies {
  database: DatabaseSync
  transaction: <T>(operation: () => T) => T
  requireSession: (sessionId: string) => unknown
  appendEvent: (sessionId: string, turnId: null, event: SSEEvent) => unknown
}

export class RuntimeCanvasStore {
  constructor(private readonly dependencies: RuntimeCanvasStoreDependencies) {}

  getFrame(sessionId: string, frameId: string): CanvasFrame | undefined {
    const row = this.dependencies.database.prepare(`
      SELECT body_json FROM canvas_frames WHERE session_id = ? AND frame_id = ?
    `).get(sessionId, frameId) as CanvasProjectionRow | undefined
    return row ? CanvasFrameSchema.parse(JSON.parse(row.body_json)) : undefined
  }

  listFrames(sessionId: string): CanvasFrame[] {
    const rows = this.dependencies.database.prepare(`
      SELECT body_json
      FROM canvas_frames
      WHERE session_id = ?
      ORDER BY CAST(json_extract(body_json, '$.createdAt') AS INTEGER), rowid
    `).all(sessionId) as CanvasProjectionRow[]
    return rows.map((row) => CanvasFrameSchema.parse(JSON.parse(row.body_json)))
  }

  listSections(sessionId: string): CanvasSection[] {
    const rows = this.dependencies.database.prepare(`
      SELECT body_json
      FROM canvas_sections
      WHERE session_id = ?
      ORDER BY CAST(json_extract(body_json, '$.createdAt') AS INTEGER), rowid
    `).all(sessionId) as CanvasProjectionRow[]
    return rows.map((row) => CanvasSectionSchema.parse(JSON.parse(row.body_json)))
  }

  applyMutation(
    sessionId: string,
    requestId: string,
    commandInput: CanvasMutationCommand,
  ): CanvasOperationResult {
    return this.dependencies.transaction(() => {
      this.dependencies.requireSession(sessionId)
      const cached = this.operationRequestResult(sessionId, requestId)
      if (cached) return cached

      const command = CanvasMutationCommandSchema.parse(commandInput)
      const frames = this.listFrames(sessionId)
      const sections = this.listSections(sessionId)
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

      this.dependencies.database.prepare(`
        UPDATE canvas_operations SET state = 'discarded'
        WHERE session_id = ? AND state = 'undone'
      `).run(sessionId)
      const sequence = this.nextOperationSequence(sessionId)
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
      this.applyProjectionPatch(sessionId, record.after)
      this.dependencies.database.prepare(`
        INSERT INTO canvas_operations (
          operation_id, session_id, sequence, state, body_json, created_at
        ) VALUES (?, ?, ?, 'applied', ?, ?)
      `).run(operationId, sessionId, sequence, JSON.stringify(record), createdAt)
      const result = this.operationResult(record)
      this.putOperationRequestResult(sessionId, requestId, result, createdAt)
      return result
    })
  }

  applyHistory(
    sessionId: string,
    requestId: string,
    action: 'undo' | 'redo',
  ): CanvasOperationResult {
    return this.dependencies.transaction(() => {
      this.dependencies.requireSession(sessionId)
      const cached = this.operationRequestResult(sessionId, requestId)
      if (cached) return cached
      const row = this.dependencies.database.prepare(action === 'undo'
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
      this.assertProjectionPatchCurrent(sessionId, expected)
      this.applyProjectionPatch(sessionId, target)
      this.dependencies.database.prepare(`
        UPDATE canvas_operations SET state = ? WHERE operation_id = ?
      `).run(action === 'undo' ? 'undone' : 'applied', record.operationId)
      const result = this.operationResult(record)
      this.putOperationRequestResult(sessionId, requestId, result, Date.now())
      return result
    })
  }

  historyState(sessionId: string): { canUndo: boolean; canRedo: boolean } {
    this.dependencies.requireSession(sessionId)
    return this.historyAvailability(sessionId)
  }

  putFrame(frame: CanvasFrame): void {
    const validated = CanvasFrameSchema.parse(frame)
    this.dependencies.database.prepare(`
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

  putSection(section: CanvasSection): void {
    const validated = CanvasSectionSchema.parse(section)
    this.dependencies.database.prepare(`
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

  snapshotRevision(sessionId: string): string {
    const snapshot = {
      frames: this.listFrames(sessionId).map((frame) => ({
        frameId: frame.frameId,
        status: frame.status,
        updatedAt: frame.updatedAt,
        ...('snapshotRevision' in frame ? { snapshotRevision: frame.snapshotRevision } : {}),
      })),
      sections: this.listSections(sessionId).map((section) => ({
        sectionId: section.sectionId,
        updatedAt: section.updatedAt,
      })),
    }
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
  }

  private applyProjectionPatch(sessionId: string, patchInput: CanvasProjectionPatch): void {
    const patch = CanvasProjectionPatchSchema.parse(patchInput)
    for (const { value } of patch.sections) {
      if (!value) continue
      if (value.sessionId !== sessionId) throw new Error('Canvas Section session mismatch')
      this.putSection(value)
      this.dependencies.appendEvent(sessionId, null, {
        type: 'canvas.section.upsert',
        data: { section: value },
      })
    }
    for (const { value } of patch.frames) {
      if (!value) continue
      if (value.sessionId !== sessionId) throw new Error('Canvas Frame session mismatch')
      this.putFrame(value)
      this.dependencies.appendEvent(sessionId, null, {
        type: 'canvas.frame.upsert',
        data: { frame: value },
      })
    }
    for (const { id, value } of patch.frames) {
      if (value) continue
      this.dependencies.database.prepare(`
        DELETE FROM canvas_frames WHERE session_id = ? AND frame_id = ?
      `).run(sessionId, id)
      this.dependencies.appendEvent(sessionId, null, {
        type: 'canvas.frame.remove',
        data: { frameId: id },
      })
    }
    for (const { id, value } of patch.sections) {
      if (value) continue
      this.dependencies.database.prepare(`
        DELETE FROM canvas_sections WHERE session_id = ? AND section_id = ?
      `).run(sessionId, id)
      this.dependencies.appendEvent(sessionId, null, {
        type: 'canvas.section.remove',
        data: { sectionId: id },
      })
    }
  }

  private assertProjectionPatchCurrent(
    sessionId: string,
    expectedInput: CanvasProjectionPatch,
  ): void {
    const expected = CanvasProjectionPatchSchema.parse(expectedInput)
    for (const item of expected.frames) {
      const current = this.getFrame(sessionId, item.id) ?? null
      if (!isDeepStrictEqual(current, item.value)) {
        throw new CanvasOperationConflictError('Frame 已被后续操作更新，无法安全撤销')
      }
    }
    const currentSections = new Map(
      this.listSections(sessionId).map((section) => [section.sectionId, section]),
    )
    for (const item of expected.sections) {
      const current = currentSections.get(item.id) ?? null
      if (!isDeepStrictEqual(current, item.value)) {
        throw new CanvasOperationConflictError('分组已被后续操作更新，无法安全撤销')
      }
    }
  }

  private nextOperationSequence(sessionId: string): number {
    const row = this.dependencies.database.prepare(`
      SELECT COALESCE(MAX(sequence), 0) AS sequence
      FROM canvas_operations WHERE session_id = ?
    `).get(sessionId) as { sequence: number }
    return row.sequence + 1
  }

  private operationResult(record: CanvasOperationRecord): CanvasOperationResult {
    const { canUndo, canRedo } = this.historyAvailability(record.sessionId)
    return CanvasOperationResultSchema.parse({
      ok: true,
      operationId: record.operationId,
      frameIds: record.frameIds,
      sectionIds: record.sectionIds,
      canUndo,
      canRedo,
    })
  }

  private historyAvailability(sessionId: string): { canUndo: boolean; canRedo: boolean } {
    const canUndo = Boolean(this.dependencies.database.prepare(`
      SELECT 1 FROM canvas_operations
      WHERE session_id = ? AND state = 'applied' LIMIT 1
    `).get(sessionId))
    const canRedo = Boolean(this.dependencies.database.prepare(`
      SELECT 1 FROM canvas_operations
      WHERE session_id = ? AND state = 'undone' LIMIT 1
    `).get(sessionId))
    return { canUndo, canRedo }
  }

  private operationRequestResult(
    sessionId: string,
    requestId: string,
  ): CanvasOperationResult | undefined {
    const row = this.dependencies.database.prepare(`
      SELECT result_json FROM canvas_operation_requests
      WHERE session_id = ? AND request_id = ?
    `).get(sessionId, requestId) as { result_json: string } | undefined
    return row
      ? CanvasOperationResultSchema.parse(JSON.parse(row.result_json))
      : undefined
  }

  private putOperationRequestResult(
    sessionId: string,
    requestId: string,
    result: CanvasOperationResult,
    createdAt: number,
  ): void {
    this.dependencies.database.prepare(`
      INSERT INTO canvas_operation_requests (session_id, request_id, result_json, created_at)
      VALUES (?, ?, ?, ?)
    `).run(sessionId, requestId, JSON.stringify(result), createdAt)
  }
}
