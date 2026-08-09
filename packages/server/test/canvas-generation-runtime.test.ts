import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { CanvasGenerationIntent } from '@design-agent/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RuntimeStore } from '../src/runtime-store'

const REVISION_A = 'a'.repeat(64)
const REVISION_C = 'c'.repeat(64)

describe('Canvas generation runtime', () => {
  let root: string
  let store: RuntimeStore

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'canvas-generation-runtime-'))
    store = new RuntimeStore(join(root, 'runtime.sqlite'))
  })

  afterEach(async () => {
    store.close()
    await rm(root, { recursive: true, force: true })
  })

  it('allocates no target Frames until an intent is accepted', () => {
    const session = store.createSession({ workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'initial',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计首页', skillId: 'claude-design' },
      },
    }).turn
    const generation = store.canvasGenerationForTurn(turn.id)

    expect(generation).toMatchObject({ state: 'planning', attachments: [] })
    expect(store.listCanvasFrames(session.id)).toEqual([])

    const intent: CanvasGenerationIntent = {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: '首页' }],
    }
    store.markCanvasGenerationAwaitingConfirmation(turn.id, intent)

    expect(store.canvasGenerationForTurn(turn.id)?.state).toBe('awaiting_confirmation')
    expect(store.listCanvasFrames(session.id)).toEqual([])
  })

  it('reuses target identities for an idempotent declaration', () => {
    const session = store.createSession({ workspacePath: join(root, 'workspace') })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'initial',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计首页', skillId: 'claude-design' },
      },
    }).turn
    const intent: CanvasGenerationIntent = {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: '首页' }],
    }

    const first = store.acceptCanvasGenerationIntent(turn.id, intent)
    const duplicate = store.acceptCanvasGenerationIntent(turn.id, intent)

    expect(duplicate).toEqual(first)
    expect(store.listCanvasFrames(session.id)).toHaveLength(1)
  })

  it('keeps references read-only and creates only a child of each output base', () => {
    const session = store.createSession({ workspacePath: join(root, 'workspace') })
    const initial = store.admitTurn({
      sessionId: session.id,
      requestId: 'initial',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计 A 和 C', skillId: 'claude-design' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const initialManifest = store.acceptCanvasGenerationIntent(initial.id, {
      references: [],
      outputs: [
        { key: 'a', logicalPageId: 'a', title: 'A 页面' },
        { key: 'c', logicalPageId: 'c', title: 'C 页面' },
      ],
    })
    for (const [index, target] of initialManifest.targets.entries()) {
      store.recordAgentEvent(initial.id, {
        type: 'canvas.page_generated',
        data: {
          pageId: `page-${index}`,
          path: target.path,
          title: index === 0 ? 'A 页面' : 'C 页面',
          revision: index === 0 ? REVISION_A : REVISION_C,
        },
      })
    }
    store.finishTurn(initial.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })
    const [frameA, frameC] = store.listCanvasFrames(session.id)
    expect(frameA?.status).toBe('done')
    expect(frameC?.status).toBe('done')
    if (frameA?.status !== 'done' || frameC?.status !== 'done') return

    const next = store.admitTurn({
      sessionId: session.id,
      requestId: 'variant',
      intent: {
        type: 'steer',
        text: '参考 A 页面修改 C 页面',
        canvasAttachments: [
          { kind: 'canvas_frame', frameId: frameA.frameId, snapshotRevision: REVISION_A },
          { kind: 'canvas_frame', frameId: frameC.frameId, snapshotRevision: REVISION_C },
        ],
      },
    }).turn
    const manifest = store.acceptCanvasGenerationIntent(next.id, {
      references: [{ frameId: frameA.frameId, snapshotRevision: REVISION_A }],
      outputs: [{
        key: 'c-variant',
        basedOn: { frameId: frameC.frameId, snapshotRevision: REVISION_C },
        logicalPageId: 'c',
        title: 'C 页面修改稿',
      }],
    })

    expect(manifest.targets).toHaveLength(1)
    expect(manifest.targets[0]).toMatchObject({ basedOnFrameId: frameC.frameId })
    const child = store.getCanvasFrame(session.id, manifest.targets[0]!.frameId)
    expect(child).toMatchObject({ parentFrameId: frameC.frameId, status: 'generating' })
    expect(store.listCanvasFrames(session.id).filter((frame) => frame.parentFrameId === frameA.frameId)).toEqual([])
  })

  it('freezes a pending Frame attachment to its published snapshot before starting', () => {
    const session = store.createSession({ workspacePath: join(root, 'workspace') })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'first',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计首页', skillId: 'claude-design' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const manifest = store.acceptCanvasGenerationIntent(first.id, {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: '首页' }],
    })
    const target = manifest.targets[0]!
    const next = store.admitTurn({
      sessionId: session.id,
      requestId: 'next',
      intent: {
        type: 'steer',
        text: '基于这个首页设计详情页',
        canvasAttachments: [{
          kind: 'canvas_frame',
          frameId: target.frameId,
          producingGenerationId: store.canvasGenerationForTurn(first.id)!.generationId,
        }],
      },
    }).turn
    store.recordAgentEvent(first.id, {
      type: 'canvas.page_generated',
      data: {
        pageId: 'home',
        path: target.path,
        title: '首页',
        revision: REVISION_A,
      },
    })
    store.finishTurn(first.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })

    store.claimNextTurn(session.id)

    expect(store.canvasGenerationForTurn(next.id)).toMatchObject({
      state: 'planning',
      attachments: [{
        kind: 'canvas_frame',
        frameId: target.frameId,
        snapshotRevision: REVISION_A,
      }],
    })
  })

  it('blocks a dependent turn when its producing generation fails', () => {
    const session = store.createSession({ workspacePath: join(root, 'workspace') })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'first',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计首页', skillId: 'claude-design' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const target = store.acceptCanvasGenerationIntent(first.id, {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: '首页' }],
    }).targets[0]!
    const next = store.admitTurn({
      sessionId: session.id,
      requestId: 'next',
      intent: {
        type: 'steer',
        text: '继续设计详情页',
        canvasAttachments: [{
          kind: 'canvas_frame',
          frameId: target.frameId,
          producingGenerationId: store.canvasGenerationForTurn(first.id)!.generationId,
        }],
      },
    }).turn
    store.finishTurn(first.id, {
      state: 'failed',
      recoveryMode: 'resume',
      resultReason: 'provider_error',
      failure: { kind: 'provider_error', message: 'Provider failed' },
    })

    store.claimNextTurn(session.id)

    expect(store.canvasGenerationForTurn(next.id)?.state).toBe('blocked')
  })
})
