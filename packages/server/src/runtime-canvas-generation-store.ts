import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  CanvasGenerationBatchSchema,
  CanvasGenerationIntentSchema,
  RUNTIME_PROTOCOL_LIMITS,
  type CanvasFrame,
  type CanvasGenerationBatch,
  type CanvasGenerationIntent,
  type CanvasGenerationManifest,
  type SSEEvent,
} from '@design-agent/shared'
import { planCanvasGenerationTargets } from './canvas-generation-targets.js'
import type { RuntimeCanvasStore } from './runtime-canvas-store.js'
import {
  canvasFrameBase,
  canvasFrameContentUrl,
  canvasIntentDigest,
  sameCanvasFrameProjection,
  type CanvasEvent,
} from './runtime-canvas-projection.js'
import type { RuntimeTurn } from './runtime-records.js'
import type { CanvasProjectionRow } from './runtime-store-rows.js'
import {
  monotonicTimestamp,
  type FinishTurnInput,
} from './runtime-terminal-projection.js'

interface RuntimeCanvasGenerationStoreDependencies {
  database: DatabaseSync
  canvas: RuntimeCanvasStore
  transaction: <T>(operation: () => T) => T
  getTurn: (turnId: string) => RuntimeTurn | undefined
  requireTurn: (turnId: string) => RuntimeTurn
  appendEvent: (sessionId: string, turnId: string, event: SSEEvent) => unknown
}

export class RuntimeCanvasGenerationStore {
  constructor(private readonly dependencies: RuntimeCanvasGenerationStoreDependencies) {}

  list(sessionId: string): CanvasGenerationBatch[] {
    const rows = this.dependencies.database.prepare(`
      SELECT body_json FROM generation_batches WHERE session_id = ? ORDER BY created_at, rowid
    `).all(sessionId) as CanvasProjectionRow[]
    return rows.map((row) => CanvasGenerationBatchSchema.parse(JSON.parse(row.body_json)))
  }

  forTurn(turnId: string): CanvasGenerationBatch | undefined {
    const row = this.dependencies.database.prepare(`
      SELECT body_json FROM generation_batches WHERE turn_id = ?
    `).get(turnId) as CanvasProjectionRow | undefined
    if (row) return CanvasGenerationBatchSchema.parse(JSON.parse(row.body_json))
    const turn = this.dependencies.getTurn(turnId)
    return turn?.intent.type === 'recover'
      ? this.forTurn(turn.intent.sourceTurnId)
      : undefined
  }

  put(generation: CanvasGenerationBatch): void {
    const validated = CanvasGenerationBatchSchema.parse(generation)
    this.dependencies.database.prepare(`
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

  markAwaitingConfirmation(
    turnId: string,
    intentInput: CanvasGenerationIntent,
  ): CanvasGenerationBatch {
    return this.dependencies.transaction(() => {
      const generation = this.requireForTurn(turnId)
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
      this.put(next)
      this.appendGenerationEvent(next, turnId)
      return next
    })
  }

  acceptIntent(
    turnId: string,
    intentInput: CanvasGenerationIntent,
  ): CanvasGenerationManifest {
    return this.dependencies.transaction(() => {
      const generation = this.requireForTurn(turnId)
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
        existingFrames: this.dependencies.canvas.listFrames(generation.sessionId),
        existingSections: this.dependencies.canvas.listSections(generation.sessionId),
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
      this.put(accepted)
      for (const section of planned.sections) this.dependencies.canvas.putSection(section)
      for (const frame of planned.frames) this.dependencies.canvas.putFrame(frame)
      this.appendGenerationEvent(accepted, turnId)
      for (const section of planned.sections) {
        this.dependencies.appendEvent(accepted.sessionId, turnId, {
          type: 'canvas.section.upsert',
          data: { section },
        })
      }
      for (const frame of planned.frames) {
        this.dependencies.appendEvent(accepted.sessionId, turnId, {
          type: 'canvas.frame.upsert',
          data: { frame },
        })
      }
      return { generationId: accepted.generationId, targets: planned.targets }
    })
  }

  retry(
    generationId: string,
    retryTurnId: string,
    state: 'accepted' | 'generating',
  ): CanvasGenerationBatch {
    return this.dependencies.transaction(() => {
      const generation = this.require(generationId)
      const retryTurn = this.dependencies.requireTurn(retryTurnId)
      if (retryTurn.sessionId !== generation.sessionId || retryTurn.intent.type !== 'recover') {
        throw new Error('Canvas generation retry must belong to a recovery turn in the same session')
      }
      if (generation.state !== 'failed' && generation.state !== 'interrupted') {
        throw new Error(`Canvas generation cannot retry from state ${generation.state}`)
      }
      for (const target of generation.targets ?? []) {
        const current = this.dependencies.canvas.getFrame(generation.sessionId, target.frameId)
        if (!current || current.status === 'done' || current.status === 'archived') continue
        const source = current.parentFrameId
          ? this.dependencies.canvas.getFrame(generation.sessionId, current.parentFrameId)
          : undefined
        const frame: CanvasFrame = {
          ...canvasFrameBase(current),
          status: 'generating',
          ...(source?.status === 'done' ? { baseContentUrl: source.contentUrl } : {}),
          updatedAt: monotonicTimestamp(current.updatedAt),
        }
        this.dependencies.canvas.putFrame(frame)
        this.appendFrameEvent(generation.sessionId, retryTurnId, frame)
      }
      const { completedAt: _completedAt, ...generationBase } = generation
      const retried: CanvasGenerationBatch = { ...generationBase, state }
      this.put(retried)
      this.appendGenerationEvent(retried, retryTurnId)
      return retried
    })
  }

  markMaterialized(
    generationId: string,
    eventTurnId?: string,
  ): CanvasGenerationBatch {
    return this.updateState(generationId, 'generating', eventTurnId)
  }

  fail(
    generationId: string,
    reason: string,
    eventTurnId?: string,
  ): CanvasGenerationBatch {
    return this.dependencies.transaction(() => {
      const generation = this.require(generationId)
      const ownerTurnId = eventTurnId ?? generation.turnId
      const error = reason.trim().slice(0, RUNTIME_PROTOCOL_LIMITS.canvasErrorCharacters)
        || 'Canvas target materialization failed'
      for (const target of generation.targets ?? []) {
        const current = this.dependencies.canvas.getFrame(generation.sessionId, target.frameId)
        if (!current || current.status === 'done' || current.status === 'archived') continue
        const frame: CanvasFrame = {
          ...canvasFrameBase(current),
          status: 'error',
          error,
          updatedAt: monotonicTimestamp(current.updatedAt),
        }
        this.dependencies.canvas.putFrame(frame)
        this.appendFrameEvent(generation.sessionId, ownerTurnId, frame)
      }
      const failed: CanvasGenerationBatch = {
        ...generation,
        state: 'failed',
        completedAt: monotonicTimestamp(generation.createdAt),
      }
      this.put(failed)
      this.appendGenerationEvent(failed, ownerTurnId)
      return failed
    })
  }

  applyFrameEvent(turn: RuntimeTurn, event: CanvasEvent): CanvasFrame | undefined {
    const generation = this.forTurn(turn.id)
    const path = event.data.path
    if (!generation?.targets || !path) return undefined
    const target = generation.targets.find((candidate) => candidate.path === path)
    if (!target) return undefined
    const current = this.dependencies.canvas.getFrame(turn.sessionId, target.frameId)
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
    this.dependencies.canvas.putFrame(frame)

    const targetFrames = generation.targets.map((candidate) => (
      candidate.frameId === frame.frameId
        ? frame
        : this.dependencies.canvas.getFrame(turn.sessionId, candidate.frameId)
    ))
    const nextState = targetFrames.every((candidate) => candidate?.status === 'done')
      ? 'publishing' as const
      : 'generating' as const
    if (generation.state !== nextState) {
      const nextGeneration: CanvasGenerationBatch = { ...generation, state: nextState }
      this.put(nextGeneration)
      this.appendGenerationEvent(nextGeneration, turn.id)
    }
    return frame
  }

  settleForTurn(
    turn: RuntimeTurn,
    turnState: FinishTurnInput['state'],
    summary: string | undefined,
    completedAt: number,
  ): void {
    const generation = this.forTurn(turn.id)
    if (!generation) return

    const frames = (generation.targets ?? []).flatMap((target) => {
      const frame = this.dependencies.canvas.getFrame(turn.sessionId, target.frameId)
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
      this.dependencies.canvas.putFrame(frame)
      this.appendFrameEvent(turn.sessionId, turn.id, frame)
    }

    const completedFrames = (generation.targets ?? []).map((target) => (
      this.dependencies.canvas.getFrame(turn.sessionId, target.frameId)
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
    this.put(settled)
    this.appendGenerationEvent(settled, turn.id)
  }

  private requireForTurn(turnId: string): CanvasGenerationBatch {
    const generation = this.forTurn(turnId)
    if (!generation) throw new Error(`Canvas generation not found for turn: ${turnId}`)
    return generation
  }

  private require(generationId: string): CanvasGenerationBatch {
    const row = this.dependencies.database.prepare(`
      SELECT body_json FROM generation_batches WHERE generation_id = ?
    `).get(generationId) as CanvasProjectionRow | undefined
    if (!row) throw new Error(`Canvas generation not found: ${generationId}`)
    return CanvasGenerationBatchSchema.parse(JSON.parse(row.body_json))
  }

  private updateState(
    generationId: string,
    state: CanvasGenerationBatch['state'],
    eventTurnId?: string,
  ): CanvasGenerationBatch {
    return this.dependencies.transaction(() => {
      const current = this.require(generationId)
      const generation: CanvasGenerationBatch = { ...current, state }
      this.put(generation)
      this.appendGenerationEvent(generation, eventTurnId ?? generation.turnId)
      return generation
    })
  }

  private appendFrameEvent(sessionId: string, turnId: string, frame: CanvasFrame): void {
    this.dependencies.appendEvent(sessionId, turnId, {
      type: 'canvas.frame.upsert',
      data: { frame },
    })
  }

  private appendGenerationEvent(generation: CanvasGenerationBatch, turnId: string): void {
    this.dependencies.appendEvent(generation.sessionId, turnId, {
      type: 'canvas.generation.upsert',
      data: { generation },
    })
  }
}
