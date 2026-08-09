import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RuntimeStore } from '../src/runtime-store'

const REVISION = 'a'.repeat(64)

describe('durable Canvas operations', () => {
  let root = ''
  let store: RuntimeStore

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'design-agent-canvas-operations-'))
    store = new RuntimeStore(join(root, 'runtime.sqlite'))
  })

  afterEach(async () => {
    store.close()
    await rm(root, { recursive: true, force: true })
  })

  it('moves a Section with its members and replays duplicate/archive through undo and redo', () => {
    const session = store.createSession({ title: 'Canvas', workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'generate-flow',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Build a flow', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const manifest = store.acceptCanvasGenerationIntent(turn.id, {
      references: [],
      groups: [{ key: 'flow', title: 'Account flow' }],
      outputs: [
        { key: 'start', logicalPageId: 'start', title: 'Start V1', groupKey: 'flow' },
        { key: 'finish', logicalPageId: 'finish', title: 'Finish V1', groupKey: 'flow' },
      ],
    })
    for (const target of manifest.targets) {
      store.recordAgentEvent(turn.id, {
        type: 'canvas.page_generated',
        data: {
          pageId: target.outputKey,
          path: target.path,
          title: 'Manifest title shared by every page',
          revision: REVISION,
        },
      })
    }
    store.finishTurn(turn.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })

    const initial = store.bootstrap(session.id)
    const section = initial.canvasSections[0]!
    const sourceFrames = initial.canvasFrames
    expect(sourceFrames.map((frame) => frame.title)).toEqual(['Start V1', 'Finish V1'])

    const firstFrame = sourceFrames[0]!
    store.applyCanvasMutation(session.id, randomUUID(), {
      type: 'move',
      objects: [{
        kind: 'frame',
        id: firstFrame.frameId,
        updatedAt: firstFrame.updatedAt,
        x: firstFrame.x + 24,
        y: firstFrame.y,
      }],
    })
    expect(store.listCanvasFrames(session.id).map((frame) => frame.title))
      .toEqual(['Start V1', 'Finish V1'])
    store.applyCanvasHistory(session.id, randomUUID(), 'undo')

    const move = store.applyCanvasMutation(session.id, randomUUID(), {
      type: 'move',
      objects: [{
        kind: 'section',
        id: section.sectionId,
        updatedAt: section.updatedAt,
        x: section.x + 120,
        y: section.y + 80,
      }],
    })
    expect(move.canUndo).toBe(true)
    const moved = store.bootstrap(session.id)
    expect(moved.canvasSections[0]).toMatchObject({ x: section.x + 120, y: section.y + 80 })
    for (const frame of moved.canvasFrames) {
      const original = sourceFrames.find((candidate) => candidate.frameId === frame.frameId)!
      expect(frame.x - original.x).toBe(120)
      expect(frame.y - original.y).toBe(80)
    }

    const movedSection = moved.canvasSections[0]!
    const duplicateRequestId = randomUUID()
    const duplicate = store.applyCanvasMutation(session.id, duplicateRequestId, {
      type: 'duplicate',
      objects: [{
        kind: 'section',
        id: movedSection.sectionId,
        updatedAt: movedSection.updatedAt,
      }],
    })
    const duplicateRetry = store.applyCanvasMutation(session.id, duplicateRequestId, {
      type: 'duplicate',
      objects: [{
        kind: 'section',
        id: movedSection.sectionId,
        updatedAt: movedSection.updatedAt,
      }],
    })
    expect(duplicateRetry).toEqual(duplicate)
    expect(duplicate.frameIds).toHaveLength(2)
    expect(duplicate.sectionIds).toHaveLength(1)
    const duplicated = store.bootstrap(session.id)
    expect(duplicated.canvasFrames).toHaveLength(4)
    expect(duplicated.canvasSections).toHaveLength(2)
    for (const duplicateId of duplicate.frameIds) {
      const frame = store.getCanvasFrame(session.id, duplicateId)
      expect(frame).toMatchObject({
        status: 'done',
        snapshotRevision: REVISION,
      })
      expect(frame?.contentUrl).toContain(`/frames/${duplicateId}/snapshots/${REVISION}/`)
    }

    const duplicateSection = duplicated.canvasSections.find(
      (candidate) => candidate.sectionId === duplicate.sectionIds[0],
    )!
    store.applyCanvasMutation(session.id, randomUUID(), {
      type: 'archive',
      objects: [{
        kind: 'section',
        id: duplicateSection.sectionId,
        updatedAt: duplicateSection.updatedAt,
      }],
    })
    expect(store.bootstrap(session.id).canvasSections).toHaveLength(1)
    expect(duplicate.frameIds.map((id) => store.getCanvasFrame(session.id, id)?.status))
      .toEqual(['archived', 'archived'])

    const undone = store.applyCanvasHistory(session.id, randomUUID(), 'undo')
    expect(undone.canRedo).toBe(true)
    expect(store.bootstrap(session.id).canvasSections).toHaveLength(2)
    expect(duplicate.frameIds.map((id) => store.getCanvasFrame(session.id, id)?.status))
      .toEqual(['done', 'done'])

    const redone = store.applyCanvasHistory(session.id, randomUUID(), 'redo')
    expect(redone.canUndo).toBe(true)
    expect(store.bootstrap(session.id).canvasSections).toHaveLength(1)
    expect(duplicate.frameIds.map((id) => store.getCanvasFrame(session.id, id)?.status))
      .toEqual(['archived', 'archived'])
  })
})
