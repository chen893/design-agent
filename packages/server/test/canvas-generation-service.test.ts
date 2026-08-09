import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  canvasPageIdFromHtmlPath,
  computeWorkspaceProjectRevision,
} from '@design-agent/agent-core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CanvasGenerationService } from '../src/canvas-generation-service'
import { CanvasArtifactStore } from '../src/canvas-revisions'
import { RuntimeStore } from '../src/runtime-store'

describe('CanvasGenerationService', () => {
  let root: string
  let workspace: string
  let store: RuntimeStore
  let artifacts: CanvasArtifactStore
  let service: CanvasGenerationService

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'canvas-generation-service-'))
    workspace = join(root, 'workspace')
    await mkdir(workspace)
    store = new RuntimeStore(join(root, 'runtime.sqlite'))
    artifacts = new CanvasArtifactStore({
      maxCanvasProjectFileBytes: 1024 * 1024,
      maxCanvasProjectTotalBytes: 4 * 1024 * 1024,
      maxCanvasProjectFiles: 100,
      maxRevisionsPerPage: 20,
    })
    service = new CanvasGenerationService({ store, artifacts })
  })

  afterEach(async () => {
    store.close()
    await rm(root, { recursive: true, force: true })
  })

  it('scaffolds blank outputs only after declaration and returns manifest paths', () => {
    const session = store.createSession({ workspacePath: workspace })
    const turn = store.admitTurn({
      sessionId: session.id,
      requestId: 'blank',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计一个首页', skillId: 'claude-design' },
      },
    }).turn

    expect(store.listCanvasFrames(session.id)).toEqual([])
    const intent = {
      references: [],
      outputs: [{
        key: 'home',
        logicalPageId: 'home',
        title: '首页',
        deviceType: 'mobile' as const,
        previewFrame: 'host' as const,
      }],
    }
    const result = service.declare({
      turnId: turn.id,
      intent,
    })

    expect(result.status).toBe('accepted')
    if (result.status !== 'accepted') return
    const [target] = result.manifest.targets
    expect(target).toBeDefined()
    expect(existsSync(join(workspace, target!.path))).toBe(true)
    expect(existsSync(join(workspace, target!.projectId, `${target!.projectId}.design`))).toBe(true)
    expect(store.canvasGenerationForTurn(turn.id)?.state).toBe('generating')
    expect(service.declare({
      turnId: turn.id,
      intent: {
        references: [],
        outputs: [{ key: 'search', logicalPageId: 'search', title: '搜索' }],
      },
    })).toEqual({
      status: 'rejected',
      reason: 'This turn already accepted a different Canvas declaration. '
        + 'Do not retry by removing or adding requested outputs or groups; '
        + 'only the targets from the accepted manifest are writable.',
    })
  })

  it('materializes a basedOn output into an isolated project and leaves the source unchanged', async () => {
    const session = store.createSession({ workspacePath: workspace })
    const initial = store.admitTurn({
      sessionId: session.id,
      requestId: 'source',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计 C 页面', skillId: 'claude-design' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const sourceResult = service.declare({
      turnId: initial.id,
      intent: {
        references: [],
        outputs: [{ key: 'c', logicalPageId: 'c', title: 'C 页面' }],
      },
    })
    expect(sourceResult.status).toBe('accepted')
    if (sourceResult.status !== 'accepted') return
    const sourceTarget = sourceResult.manifest.targets[0]!
    const sourceAbsolutePath = join(workspace, sourceTarget.path)
    const sourceHtml = '<!doctype html><html><head><title>C 页面</title></head><body><main>source</main></body></html>'
    await writeFile(sourceAbsolutePath, sourceHtml)
    const revision = computeWorkspaceProjectRevision(
      join(workspace, sourceTarget.projectId),
      {
        maxCanvasProjectFileBytes: 1024 * 1024,
        maxCanvasProjectTotalBytes: 4 * 1024 * 1024,
        maxCanvasProjectFiles: 100,
      },
    ).revision
    artifacts.capture(store.requireSessionRecord(session.id), {
      pageId: canvasPageIdFromHtmlPath(sourceTarget.path),
      revision,
      title: 'C 页面',
      path: sourceTarget.path,
    })
    store.recordAgentEvent(initial.id, {
      type: 'canvas.page_generated',
      data: {
        pageId: canvasPageIdFromHtmlPath(sourceTarget.path),
        path: sourceTarget.path,
        title: 'C 页面',
        revision,
      },
    })
    store.finishTurn(initial.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })
    const sourceFrame = store.listCanvasFrames(session.id)[0]
    expect(sourceFrame?.status).toBe('done')
    if (sourceFrame?.status !== 'done') return

    const edit = store.admitTurn({
      sessionId: session.id,
      requestId: 'edit',
      intent: {
        type: 'steer',
        text: '修改 C 页面',
        canvasAttachments: [{
          kind: 'canvas_frame',
          frameId: sourceFrame.frameId,
          snapshotRevision: revision,
        }],
      },
    }).turn
    store.claimNextTurn(session.id)
    const editResult = service.declare({
      turnId: edit.id,
      intent: {
        references: [{ frameId: sourceFrame.frameId, snapshotRevision: revision }],
        outputs: [{
          key: 'c-variant',
          basedOn: { frameId: sourceFrame.frameId, snapshotRevision: revision },
          logicalPageId: 'c-v2',
          title: 'C 页面修改稿',
        }],
      },
    })

    expect(editResult.status).toBe('accepted')
    if (editResult.status !== 'accepted') return
    expect(store.canvasGenerationForTurn(edit.id)?.intent?.references).toEqual([])
    expect(store.canvasGenerationForTurn(edit.id)?.intent?.outputs[0]?.logicalPageId)
      .toBe(sourceFrame.logicalPageId)
    const draft = editResult.manifest.targets[0]!
    expect(await readFile(join(workspace, draft.path), 'utf8')).toBe(sourceHtml)
    expect(await readFile(sourceAbsolutePath, 'utf8')).toBe(sourceHtml)
    expect(draft.projectId).not.toBe(sourceTarget.projectId)

    const draftRevision = computeWorkspaceProjectRevision(
      join(workspace, draft.projectId),
      {
        maxCanvasProjectFileBytes: 1024 * 1024,
        maxCanvasProjectTotalBytes: 4 * 1024 * 1024,
        maxCanvasProjectFiles: 100,
      },
    ).revision
    artifacts.capture(store.requireSessionRecord(session.id), {
      pageId: canvasPageIdFromHtmlPath(draft.path),
      revision: draftRevision,
      title: 'C 页面修改稿',
      path: draft.path,
    })
    expect(() => store.recordAgentEvent(edit.id, {
      type: 'canvas.page_generated',
      data: {
        pageId: canvasPageIdFromHtmlPath(draft.path),
        path: draft.path,
        title: 'C 页面修改稿',
        revision: draftRevision,
      },
    })).not.toThrow()
    expect(store.getCanvasFrame(session.id, draft.frameId)).toMatchObject({
      status: 'done',
      snapshotRevision: draftRevision,
      parentFrameId: sourceFrame.frameId,
    })
  })

  it('reopens the original generation and draft before a recovery run starts', async () => {
    const session = store.createSession({ workspacePath: workspace })
    const intent = {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: '首页' }],
    }
    const firstTurn = store.admitTurn({
      sessionId: session.id,
      requestId: 'first',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计首页', skillId: 'claude-design' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const firstResult = service.declare({ turnId: firstTurn.id, intent })
    expect(firstResult.status).toBe('accepted')
    if (firstResult.status !== 'accepted') return
    const originalGeneration = store.canvasGenerationForTurn(firstTurn.id)!
    const target = firstResult.manifest.targets[0]!
    await writeFile(join(workspace, target.path), '<main>unfinished but valuable</main>')
    store.finishTurn(firstTurn.id, {
      state: 'failed',
      recoveryMode: 'resume',
      resultReason: 'provider_error',
      failure: { kind: 'provider_error', message: 'Provider failed' },
    })
    expect(store.getCanvasFrame(session.id, target.frameId)?.status).toBe('error')

    const retryTurn = store.admitTurn({
      sessionId: session.id,
      requestId: 'retry',
      intent: { type: 'recover', sourceTurnId: firstTurn.id },
    }).turn
    store.claimNextTurn(session.id)
    expect(store.canvasGenerationForTurn(retryTurn.id)?.generationId)
      .toBe(originalGeneration.generationId)

    const retryResult = service.prepareRecovery(retryTurn.id)

    expect(retryResult).toEqual(firstResult)
    expect(store.canvasGenerationForTurn(retryTurn.id)).toMatchObject({
      generationId: originalGeneration.generationId,
      state: 'generating',
    })
    expect(store.getCanvasFrame(session.id, target.frameId)).toMatchObject({
      frameId: target.frameId,
      status: 'generating',
    })
    expect(await readFile(join(workspace, target.path), 'utf8'))
      .toBe('<main>unfinished but valuable</main>')
  })

  it('preserves complete drafts and rebuilds missing targets during a batch retry', async () => {
    const session = store.createSession({ workspacePath: workspace })
    const intent = {
      references: [],
      outputs: [
        { key: 'home', logicalPageId: 'home', title: '首页' },
        { key: 'search', logicalPageId: 'search', title: '搜索' },
      ],
    }
    const firstTurn = store.admitTurn({
      sessionId: session.id,
      requestId: 'partial-batch',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: '设计首页和搜索页', skillId: 'claude-design' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const firstResult = service.declare({ turnId: firstTurn.id, intent })
    expect(firstResult.status).toBe('accepted')
    if (firstResult.status !== 'accepted') return
    const [preserved, missing] = firstResult.manifest.targets
    await writeFile(join(workspace, preserved!.path), '<main>preserve this draft</main>')
    store.finishTurn(firstTurn.id, {
      state: 'failed',
      recoveryMode: 'resume',
      resultReason: 'provider_error',
      failure: { kind: 'provider_error', message: 'Provider failed' },
    })
    await rm(join(workspace, missing!.projectId), { recursive: true, force: true })

    const retryTurn = store.admitTurn({
      sessionId: session.id,
      requestId: 'partial-batch-retry',
      intent: { type: 'recover', sourceTurnId: firstTurn.id },
    }).turn
    store.claimNextTurn(session.id)
    const retryResult = service.declare({ turnId: retryTurn.id, intent })

    expect(retryResult.status).toBe('accepted')
    expect(await readFile(join(workspace, preserved!.path), 'utf8'))
      .toBe('<main>preserve this draft</main>')
    expect(existsSync(join(workspace, missing!.path))).toBe(true)
    expect(store.getCanvasFrame(session.id, preserved!.frameId)?.status).toBe('generating')
    expect(store.getCanvasFrame(session.id, missing!.frameId)?.status).toBe('generating')
  })
})
