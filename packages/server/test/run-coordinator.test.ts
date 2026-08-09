import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AbortReason,
  AgentRunDoneResult,
  AgentRunHandle,
  AgentRunOptions,
} from '@design-agent/agent-core'
import { DEFAULT_AGENT_EXECUTION_CONFIG } from '@design-agent/agent-core'
import type { AgentEvent } from '@design-agent/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentRuntimeState } from '../src/agent-state'
import { RunCoordinator } from '../src/run-coordinator'
import { RuntimeStore } from '../src/runtime-store'
import type { CanvasGenerationService } from '../src/canvas-generation-service'
import { TurnTelemetry } from '../src/turn-telemetry'

const TEST_TIMEOUT_MS = 1_000

let root = ''
let store: RuntimeStore
let runtimeState: AgentRuntimeState
let calls: AgentRunOptions[]
let coordinator: RunCoordinator

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'design-agent-coordinator-'))
  store = new RuntimeStore(join(root, 'runtime.sqlite'))
  runtimeState = new AgentRuntimeState()
  calls = []
  coordinator = coordinatorWithRunner((options) => {
    calls.push(options)
    return interruptibleHandle(options)
  })
})

afterEach(async () => {
  store.close()
  await rm(root, { recursive: true, force: true })
})

describe('RunCoordinator', () => {
  it('exposes generation lineage and complete batch membership in Canvas context', async () => {
    const session = store.createSession({
      title: 'Generation lineage',
      workspacePath: join(root, 'generation-lineage'),
    })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'lineage-first',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Build two screens', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const firstManifest = store.acceptCanvasGenerationIntent(first.id, {
      references: [],
      outputs: [
        { key: 'home', logicalPageId: 'home', title: 'Home' },
        { key: 'alerts', logicalPageId: 'alerts', title: 'Alerts' },
      ],
    })
    for (const [index, target] of firstManifest.targets.entries()) {
      store.recordAgentEvent(first.id, {
        type: 'canvas.page_generated',
        data: {
          pageId: `first-${index}`,
          path: target.path,
          title: index === 0 ? 'Home' : 'Alerts',
          revision: index === 0 ? 'a'.repeat(64) : 'b'.repeat(64),
        },
      })
    }
    store.finishTurn(first.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })

    const firstFrames = store.listCanvasFrames(session.id)
    const second = store.admitTurn({
      sessionId: session.id,
      requestId: 'lineage-second',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Optimize both screens', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const secondManifest = store.acceptCanvasGenerationIntent(second.id, {
      references: [],
      outputs: firstFrames.map((frame, index) => {
        if (frame.status !== 'done') throw new Error('Expected a completed source Frame')
        return {
          key: index === 0 ? 'home-v2' : 'alerts-v2',
          basedOn: {
            frameId: frame.frameId,
            snapshotRevision: frame.snapshotRevision,
          },
          logicalPageId: frame.logicalPageId,
          title: `${frame.title} V2`,
        }
      }),
    })
    for (const [index, target] of secondManifest.targets.entries()) {
      store.recordAgentEvent(second.id, {
        type: 'canvas.page_generated',
        data: {
          pageId: `second-${index}`,
          path: target.path,
          title: index === 0 ? 'Home V2' : 'Alerts V2',
          revision: index === 0 ? 'c'.repeat(64) : 'd'.repeat(64),
        },
      })
    }
    store.finishTurn(second.id, {
      state: 'succeeded',
      recoveryMode: 'none',
      resultReason: 'success',
    })

    coordinator.submit({
      sessionId: session.id,
      requestId: 'lineage-third',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Optimize the previous round', skillId: 'od-craft' },
      },
    })

    const context = calls[0]?.canvasContext ?? ''
    const secondFrames = store.listCanvasFrames(session.id)
      .filter((frame) => frame.generationId === secondManifest.generationId)
    expect(context).toContain('generationBatches')
    expect(context).toContain(`"generationId":"${secondManifest.generationId}"`)
    expect(context).toContain(
      `"frameIds":[${secondFrames.map((frame) => `"${frame.frameId}"`).join(',')}]`,
    )
    expect(context).toContain('"isComplete":true')
    expect(context).toContain(`"parentFrameId":"${firstFrames[0]!.frameId}"`)
    expect(context).toContain('"createdAt":')
    expect(context).toContain('"updatedAt":')

    calls[0]!.onDone({ status: 'succeeded' })
    await flushMicrotasks()
    const archived = secondFrames[0]!
    store.applyCanvasMutation(session.id, '00000000-0000-4000-8000-000000000001', {
      type: 'archive',
      objects: [{ kind: 'frame', id: archived.frameId, updatedAt: archived.updatedAt }],
    })
    coordinator.submit({
      sessionId: session.id,
      requestId: 'lineage-fourth',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Optimize the previous round again', skillId: 'od-craft' },
      },
    })

    const incompleteContext = calls[1]?.canvasContext ?? ''
    expect(incompleteContext).toContain(
      `"generationId":"${secondManifest.generationId}","state":"succeeded"`,
    )
    expect(incompleteContext).toContain('"isComplete":false')
    expect(incompleteContext).toContain(`"unavailableFrameIds":["${archived.frameId}"]`)
  })

  it('turns Canvas scope option cancellation into a durable user stop', async () => {
    const declare = vi.fn(() => ({
      status: 'confirmation_required' as const,
      reason: 'The requested scope needs confirmation.',
    }))
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      return interruptibleHandle(options)
    }, TEST_TIMEOUT_MS, undefined, {
      declare,
      prepareRecovery: vi.fn(),
    } as unknown as Pick<CanvasGenerationService, 'declare' | 'prepareRecovery'>)
    const turn = submitPrompt('cancel-canvas-scope').turn
    await flushMicrotasks()

    const declaration = calls[0]!.host.declareCanvasGenerationIntent!({
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: 'Home' }],
    })
    await flushMicrotasks()
    const question = store.pendingQuestion(turn.sessionId)!
    expect(coordinator.answerQuestion({
      sessionId: turn.sessionId,
      questionId: question.id,
      answers: [{ itemId: question.items[0]!.id, values: ['取消'] }],
    })).toBe(true)

    await expect(declaration).resolves.toMatchObject({ status: 'rejected' })
    await flushMicrotasks()
    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'cancelled',
      recoveryMode: 'none',
      resultReason: 'user_stop',
    })
  })

  it('prepares a failed Canvas generation before starting its recovery Agent', async () => {
    const order: string[] = []
    const session = store.createSession({
      title: 'Canvas recovery',
      workspacePath: join(root, 'canvas-recovery'),
    })
    const source = store.admitTurn({
      sessionId: session.id,
      requestId: 'canvas-source',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const manifest = store.acceptCanvasGenerationIntent(source.id, {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: 'Home' }],
    })
    store.finishTurn(source.id, {
      state: 'failed',
      recoveryMode: 'resume',
      resultReason: 'provider_error',
      failure: { kind: 'provider_error', message: 'Provider failed' },
    })
    const recovery = store.admitTurn({
      sessionId: session.id,
      requestId: 'canvas-recovery',
      intent: { type: 'recover', sourceTurnId: source.id },
    }).turn
    const prepareRecovery = vi.fn(() => {
      order.push('prepare')
      return { status: 'accepted' as const, manifest }
    })
    coordinator = coordinatorWithRunner((options) => {
      order.push('run')
      calls.push(options)
      return passiveHandle()
    }, TEST_TIMEOUT_MS, undefined, {
      prepareRecovery,
      declare: vi.fn(),
    } as unknown as Pick<CanvasGenerationService, 'declare' | 'prepareRecovery'>)

    await coordinator.pump(session.id)

    expect(prepareRecovery).toHaveBeenCalledWith(recovery.id)
    expect(order).toEqual(['prepare', 'run'])
    expect(store.requireTurn(recovery.id).state).toBe('running')
  })

  it('does not start the model for a turn blocked by a failed Canvas dependency', async () => {
    const session = store.createSession({
      title: 'Dependency',
      workspacePath: join(root, 'dependency'),
    })
    const first = store.admitTurn({
      sessionId: session.id,
      requestId: 'first',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' },
      },
    }).turn
    store.claimNextTurn(session.id)
    const target = store.acceptCanvasGenerationIntent(first.id, {
      references: [],
      outputs: [{ key: 'home', logicalPageId: 'home', title: 'Home' }],
    }).targets[0]!
    const blocked = store.admitTurn({
      sessionId: session.id,
      requestId: 'blocked',
      intent: {
        type: 'steer',
        text: 'Continue from Home',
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

    await coordinator.pump(session.id)

    expect(calls).toEqual([])
    expect(store.requireTurn(blocked.id)).toMatchObject({
      state: 'failed',
      recoveryMode: 'restart_with_context',
      failure: {
        kind: 'completion_incomplete',
        message: '所选设计稿未成功生成，当前任务尚不能开始',
      },
    })
  })

  it('turns a synchronous runner startup error into a recoverable terminal state', () => {
    coordinator = coordinatorWithRunner(() => {
      throw new Error('SDK initialization failed')
    })

    const { turn } = submitPrompt('start-failure')

    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'failed',
      recoveryMode: 'restart_with_context',
      failure: {
        kind: 'start_failed',
        message: 'Agent 启动失败',
        detail: 'SDK initialization failed',
      },
    })
    expect(runtimeState.hasRun(turn.sessionId)).toBe(false)
  })

  it('retains a startup failure for a later durable finalization retry', async () => {
    const originalFinish = store.finishTurn.bind(store)
    const finish = vi.spyOn(store, 'finishTurn')
      .mockImplementationOnce(() => { throw new Error('temporary sqlite failure') })
      .mockImplementation((turnId, input) => originalFinish(turnId, input))
    coordinator = coordinatorWithRunner(() => {
      throw new Error('SDK initialization failed')
    })

    const { turn } = submitPrompt('start-failure-persistence-retry')
    expect(store.requireTurn(turn.id).state).toBe('running')
    expect(runtimeState.getRun(turn.sessionId)).toMatchObject({
      runId: turn.id,
      status: 'finalizing',
    })

    await coordinator.pump(turn.sessionId)
    expect(finish).toHaveBeenCalledTimes(2)
    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'failed',
      resultReason: 'start_failed',
      failure: { kind: 'start_failed', detail: 'SDK initialization failed' },
    })
    expect(runtimeState.hasRun(turn.sessionId)).toBe(false)
  })

  it('attaches a synchronously completed runner before starting its successor', async () => {
    const order: string[] = []
    const firstHandle = passiveHandle()
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      if (calls.length === 1) {
        order.push('first-entered')
        coordinator.submit({
          sessionId: options.sessionId,
          requestId: 'sync-successor',
          intent: { type: 'steer', text: 'Continue after the first result' },
        })
        options.onDone({ status: 'succeeded' })
        order.push('first-returned')
        return firstHandle
      }
      order.push('second-started')
      return passiveHandle()
    })

    const first = submitPrompt('sync-completion').turn
    await flushMicrotasks()
    const second = store.turnsForSession(first.sessionId)[1]!

    expect(order).toEqual(['first-entered', 'first-returned', 'second-started'])
    expect(firstHandle.terminate).not.toHaveBeenCalled()
    expect(store.requireTurn(first.id).state).toBe('succeeded')
    expect(store.requireTurn(second.id).state).toBe('running')
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(second.id)

    calls[1]!.onDone({ status: 'succeeded' })
    await flushMicrotasks()
  })

  it('retries a synchronous terminal result without replacing it with start_failed', async () => {
    const originalFinish = store.finishTurn.bind(store)
    const finish = vi.spyOn(store, 'finishTurn')
      .mockImplementationOnce(() => { throw new Error('temporary sqlite failure') })
      .mockImplementation((turnId, input) => originalFinish(turnId, input))
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      // Some adapters can resolve a run before returning its handle. The
      // coordinator must retain this exact result when persistence is down.
      options.onDone({ status: 'succeeded', summary: 'original synchronous result' })
      return passiveHandle()
    })

    const { turn } = submitPrompt('sync-terminal-persistence-retry')
    expect(store.requireTurn(turn.id).state).toBe('running')
    expect(runtimeState.getRun(turn.sessionId)).toMatchObject({
      runId: turn.id,
      status: 'finalizing',
    })

    await coordinator.pump(turn.sessionId)
    await flushMicrotasks()

    expect(finish).toHaveBeenCalledTimes(2)
    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'succeeded',
      resultReason: 'success',
    })
    expect(store.bootstrap(turn.sessionId).messages.at(-1)).toMatchObject({
      summary: 'original synchronous result',
    })
    expect(runtimeState.hasRun(turn.sessionId)).toBe(false)
  })

  it('persists a provider session id as soon as the runner reports it', async () => {
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      void options.onProviderSessionId('provider-session-1')
      return passiveHandle()
    })
    const { turn } = submitPrompt('provider-id')

    expect(store.requireTurn(turn.id).providerSessionId).toBe('provider-session-1')

    calls[0]!.onDone({ status: 'succeeded' })
    await flushMicrotasks()
  })

  it('correlates the durable turn, Agent telemetry, run status, and terminal span', async () => {
    const telemetry = new RecordingTurnTelemetry()
    coordinator = coordinatorWithRunner((options) => {
      expect(telemetry.inContext).toBe(true)
      calls.push(options)
      return passiveHandle()
    }, TEST_TIMEOUT_MS, undefined, undefined, telemetry)

    const { turn } = submitPrompt('telemetry-correlation')
    const persisted = store.requireTurn(turn.id)
    expect(persisted).toMatchObject({
      traceId: 'a'.repeat(32),
      rootSpanId: 'b'.repeat(16),
      state: 'running',
    })
    expect(calls[0]?.telemetry).toMatchObject({
      collectorEndpoint: 'http://127.0.0.1:4318',
      serviceName: 'design-agent-server-test-claude',
      deploymentEnvironment: 'test',
      turnId: turn.id,
    })

    calls[0]!.host.emit({
      type: 'run.status',
      data: {
        phase: 'retrying',
        health: 'degraded',
        lastTransportAt: 200,
        lastProgressAt: 100,
        retry: {
          attempt: 2,
          maxRetries: 10,
          retryAt: 500,
          reason: 'connection',
        },
      },
    })
    calls[0]!.onProviderSessionId('provider-telemetry')
    calls[0]!.onDone({
      status: 'succeeded',
      providerSessionId: 'provider-telemetry',
    })
    await flushMicrotasks()

    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'succeeded',
      traceId: 'a'.repeat(32),
      rootSpanId: 'b'.repeat(16),
      providerSessionId: 'provider-telemetry',
    })
    expect(telemetry.actions).toEqual([
      expect.objectContaining({ type: 'start', turnId: turn.id }),
      expect.objectContaining({ type: 'status', attempt: 2 }),
      expect.objectContaining({ type: 'provider', providerSessionId: 'provider-telemetry' }),
      expect.objectContaining({
        type: 'finish',
        state: 'succeeded',
        resultReason: 'success',
        inContext: true,
      }),
    ])
  })

  it('passes the applied design context identity into the next resumed turn', async () => {
    const session = store.createSession({
      title: 'Context identity',
      workspacePath: join(root, 'context-identity'),
    })
    coordinator.submit({
      sessionId: session.id,
      requestId: 'context-first',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Build', skillId: 'od-craft' },
      },
    })
    expect(calls[0]?.providerContextIdentity).toBeUndefined()

    calls[0]!.onDone({
      status: 'succeeded',
      providerSessionId: 'provider-context',
      providerContextIdentity: 'context-a',
    })
    await flushMicrotasks()

    coordinator.submit({
      sessionId: session.id,
      requestId: 'context-second',
      intent: {
        type: 'prompt',
        task: { kind: 'design', prompt: 'Refine', skillId: 'vercel-design' },
      },
    })

    expect(calls[1]).toMatchObject({
      providerSessionId: 'provider-context',
      providerContextIdentity: 'context-a',
      designSkillId: 'vercel-design',
    })
  })

  it('does not pass stale design configuration to a Skill authoring task', () => {
    const session = store.createSession({
      title: 'Test',
      workspacePath: join(root, 'skill-authoring'),
    })
    store.updateSession(session.id, {
      designSkillId: 'od-craft',
      designLibrary: 'library-1',
    })

    coordinator.submit({
      sessionId: session.id,
      requestId: 'skill-authoring',
      intent: {
        type: 'prompt',
        task: { kind: 'skill_authoring', prompt: 'Create a reusable design Skill' },
      },
    })

    expect(calls[0]).toMatchObject({
      taskKind: 'skill_authoring',
      userMessage: 'Create a reusable design Skill',
    })
    expect(calls[0]?.designSkillId).toBeUndefined()
    expect(calls[0]?.designLibrary).toBeUndefined()
  })

  it('publishes a user-visible project checkpoint only for a succeeded turn', async () => {
    const revisions = {
      capture: vi.fn(),
      preparePublication: vi.fn(),
      commitPublication: vi.fn(),
    }
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      return passiveHandle()
    }, TEST_TIMEOUT_MS, revisions)

    const succeeded = submitPrompt('publish-succeeded').turn
    const finishTurn = vi.spyOn(store, 'finishTurn')
    calls[0]!.onDone({ status: 'succeeded' })
    await flushMicrotasks()
    expect(revisions.preparePublication).toHaveBeenCalledWith(
      expect.objectContaining({ id: succeeded.sessionId }),
      succeeded.id,
    )
    expect(revisions.commitPublication).toHaveBeenCalledWith(
      expect.objectContaining({ id: succeeded.sessionId }),
      succeeded.id,
    )
    expect(revisions.preparePublication.mock.invocationCallOrder[0])
      .toBeLessThan(finishTurn.mock.invocationCallOrder[0]!)
    expect(finishTurn.mock.invocationCallOrder[0])
      .toBeLessThan(revisions.commitPublication.mock.invocationCallOrder[0]!)

    const failed = submitPrompt('publish-failed').turn
    calls[1]!.onDone({
      status: 'failed',
      failure: { kind: 'provider_error', message: 'provider failed' },
    })
    await flushMicrotasks()
    expect(store.requireTurn(failed.id).state).toBe('failed')
    expect(revisions.preparePublication).toHaveBeenCalledTimes(1)
    expect(revisions.commitPublication).toHaveBeenCalledTimes(1)
  })

  it('retries terminal persistence without releasing the owner after a transient store failure', async () => {
    const { turn } = submitPrompt('terminal-persistence-retry')
    const originalFinish = store.finishTurn.bind(store)
    const retryFinalization = vi.spyOn(runtimeState, 'retryFinalization')
    const finish = vi.spyOn(store, 'finishTurn')
      .mockImplementationOnce(() => { throw new Error('temporary sqlite failure') })
      .mockImplementation((turnId, input) => originalFinish(turnId, input))

    expect(() => calls[0]!.onDone({ status: 'succeeded' })).toThrow('temporary sqlite failure')
    expect(runtimeState.getRun(turn.sessionId)).toMatchObject({
      runId: turn.id,
      status: 'finalizing',
    })
    expect(store.requireTurn(turn.id).state).toBe('running')

    calls[0]!.onDone({ status: 'succeeded' })
    await flushMicrotasks()

    expect(finish).toHaveBeenCalledTimes(2)
    expect(retryFinalization).toHaveBeenCalledWith(turn.sessionId, turn.id)
    expect(store.requireTurn(turn.id).state).toBe('succeeded')
    expect(runtimeState.hasRun(turn.sessionId)).toBe(false)
  })

  it('keeps a queued successor fenced until the failed run retries its terminal write', async () => {
    const { turn: first } = submitPrompt('failed-finalizer-successor')
    const originalFinish = store.finishTurn.bind(store)
    const finish = vi.spyOn(store, 'finishTurn')
      .mockImplementationOnce(() => { throw new Error('temporary sqlite failure') })
      .mockImplementation((turnId, input) => originalFinish(turnId, input))

    expect(() => calls[0]!.onDone({ status: 'succeeded' })).toThrow('temporary sqlite failure')
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(first.id)

    // A later coordinator pump retries the original result without requiring
    // the SDK to emit a duplicate onDone callback.
    await coordinator.pump(first.sessionId)
    expect(finish).toHaveBeenCalledTimes(2)
    expect(store.requireTurn(first.id).state).toBe('succeeded')

    const successor = coordinator.submit({
      sessionId: first.sessionId,
      requestId: 'queued-behind-failed-finalizer',
      intent: { type: 'steer', text: 'Continue after persistence recovers' },
    }).turn

    await flushMicrotasks()
    expect(store.requireTurn(successor.id).state).toBe('running')
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(successor.id)

    // A late callback from the old run is ignored and cannot release successor.
    calls[0]!.onDone({ status: 'succeeded', summary: 'stale old result' })
    expect(store.requireTurn(successor.id).state).toBe('running')
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(successor.id)
    calls[1]!.onDone({ status: 'succeeded' })
    await flushMicrotasks()
  })

  it('maps the typed Store event budget failure onto the Host contract', () => {
    const event: AgentEvent = {
      type: 'canvas.page_generating',
      data: { pageId: 'project:home', title: 'Home' },
    }
    const eventBytes = Buffer.byteLength(JSON.stringify(event), 'utf8')
    store.close()
    store = new RuntimeStore(join(root, 'event-budget.sqlite'), {
      maxAgentEventBytesPerTurn: eventBytes,
    })
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      return passiveHandle()
    })
    submitPrompt('typed-event-budget')

    expect(calls[0]!.host.emit(event)).toEqual({ accepted: true })
    expect(calls[0]!.host.emit(event)).toMatchObject({
      accepted: false,
      reason: 'event_budget_exceeded',
    })

    calls[0]!.onDone({
      status: 'failed',
      failure: { kind: 'max_budget', message: 'event budget exhausted' },
    })
  })

  it('ignores a late finalizer without releasing or overwriting its successor', async () => {
    const first = submitPrompt('first').turn
    await flushMicrotasks()
    const second = coordinator.submit({
      sessionId: first.sessionId,
      requestId: 'second',
      intent: { type: 'steer', text: 'Use a denser layout' },
    }).turn

    await coordinator.supersede(first.sessionId)
    await flushMicrotasks()
    expect(calls).toHaveLength(2)
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(second.id)

    calls[0]!.onDone({ status: 'succeeded', summary: 'late result' })

    expect(store.requireTurn(first.id).state).toBe('interrupted')
    expect(store.requireTurn(second.id).state).toBe('running')
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(second.id)

    calls[1]!.onDone({ status: 'succeeded' })
    await flushMicrotasks()
  })

  it('does not start a successor until forced termination confirms the old process exited', async () => {
    const terminated = deferred<void>()
    let oldProcessExited = false
    let firstOptions: AgentRunOptions | undefined
    let firstTurnId = ''
    const terminate = vi.fn(async () => {
      firstOptions!.onDone({
        status: 'interrupted',
        reason: 'superseded',
        providerSessionId: 'provider-before-exit',
      })
      expect(store.requireTurn(firstTurnId)).toMatchObject({
        state: 'stopping',
        stopReason: 'superseded',
      })
      await terminated.promise
      oldProcessExited = true
    })
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      if (!firstOptions) {
        firstOptions = options
        return stubbornHandle(terminate)
      }
      expect(oldProcessExited).toBe(true)
      return interruptibleHandle(options)
    }, 5)
    const first = submitPrompt('force-first').turn
    firstTurnId = first.id
    const second = coordinator.submit({
      sessionId: first.sessionId,
      requestId: 'force-successor',
      intent: { type: 'steer', text: 'Continue with a compact layout' },
    }).turn

    const superseding = coordinator.supersede(first.sessionId)
    await vi.waitFor(() => expect(terminate).toHaveBeenCalledWith('superseded'))
    expect(calls).toHaveLength(1)
    expect(store.requireTurn(first.id)).toMatchObject({
      state: 'stopping',
      stopReason: 'superseded',
    })
    expect(store.requireTurn(first.id).providerSessionId).toBe('provider-before-exit')
    expect(store.requireTurn(second.id).state).toBe('queued')

    terminated.resolve()
    await superseding
    await flushMicrotasks()

    expect(calls).toHaveLength(2)
    expect(store.requireTurn(first.id)).toMatchObject({
      state: 'interrupted',
      recoveryMode: 'resume',
    })
    expect(store.requireTurn(second.id).state).toBe('running')
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(second.id)

    firstOptions.onDone({ status: 'succeeded', summary: 'late old result' })
    expect(store.requireTurn(first.id).state).toBe('interrupted')
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(second.id)

    calls[1]!.onDone({ status: 'succeeded' })
  })

  it('accepts recovery after a forced supersede leaves no queued successor', async () => {
    const terminate = vi.fn(async () => {})
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      return calls.length === 1
        ? stubbornHandle(terminate)
        : interruptibleHandle(options)
    }, 5)
    const first = submitPrompt('recover-after-force').turn

    await coordinator.supersede(first.sessionId)

    expect(terminate).toHaveBeenCalledWith('superseded')
    expect(store.requireTurn(first.id)).toMatchObject({
      state: 'interrupted',
      recoveryMode: 'restart_with_context',
    })
    const recovery = coordinator.submit({
      sessionId: first.sessionId,
      requestId: 'recover-forced-turn',
      intent: { type: 'recover', sourceTurnId: first.id },
    }).turn
    await flushMicrotasks()

    expect(store.requireTurn(recovery.id).state).toBe('running')
    expect(runtimeState.getRun(first.sessionId)?.runId).toBe(recovery.id)
    calls[1]!.onDone({ status: 'succeeded' })
  })

  it('does not start a queued successor after shutdown begins', async () => {
    const first = submitPrompt('first').turn
    await flushMicrotasks()
    const second = coordinator.submit({
      sessionId: first.sessionId,
      requestId: 'queued',
      intent: { type: 'steer', text: 'Follow-up' },
    }).turn

    await coordinator.shutdownActiveRuns()
    await flushMicrotasks()

    expect(calls).toHaveLength(1)
    expect(store.requireTurn(first.id).state).toBe('interrupted')
    expect(store.requireTurn(second.id).state).toBe('queued')
  })

  it('waits for every termination before reporting shutdown failures', async () => {
    const delayedExit = deferred<void>()
    const failedTerminate = vi.fn(async () => { throw new Error('kill failed') })
    const delayedTerminate = vi.fn(() => delayedExit.promise)
    coordinator = coordinatorWithRunner((options) => {
      calls.push(options)
      return calls.length === 1
        ? stubbornHandle(failedTerminate)
        : stubbornHandle(delayedTerminate)
    }, 5)
    const first = submitPrompt('shutdown-failure').turn
    const second = submitPrompt('shutdown-delayed').turn
    let shutdownSettled = false

    const shutdown = coordinator.shutdownActiveRuns().finally(() => {
      shutdownSettled = true
    })
    const rejected = expect(shutdown).rejects.toBeInstanceOf(AggregateError)
    await vi.waitFor(() => {
      expect(failedTerminate).toHaveBeenCalledWith('shutdown')
      expect(delayedTerminate).toHaveBeenCalledWith('shutdown')
    })

    expect(shutdownSettled).toBe(false)
    expect(runtimeState.getRun(second.sessionId)?.runId).toBe(second.id)

    delayedExit.resolve()
    await rejected

    expect(shutdownSettled).toBe(true)
    expect(store.requireTurn(second.id).state).toBe('interrupted')
    expect(runtimeState.hasRun(second.sessionId)).toBe(false)
    expect(store.requireTurn(first.id)).toMatchObject({
      state: 'stopping',
      stopReason: 'shutdown',
    })
    expect(runtimeState.getRun(first.sessionId)).toMatchObject({
      runId: first.id,
      status: 'terminating',
    })
  })

  it('closes and rejects the current question before starting a superseding turn', async () => {
    const first = submitPrompt('question').turn
    await flushMicrotasks()
    const answers = calls[0]!.host.waitForUserAnswers([{
      question: 'Choose a density',
      options: [{ label: 'Comfortable' }, { label: 'Compact' }],
    }])
    const rejected = expect(answers).rejects.toMatchObject({ code: 'ASK_USER_CANCELLED' })
    const question = store.pendingQuestion(first.sessionId)!

    const second = coordinator.submit({
      sessionId: first.sessionId,
      requestId: 'supersede-question',
      intent: { type: 'steer', text: 'Skip the question and use compact density' },
    }).turn
    await coordinator.supersede(first.sessionId)
    await rejected
    await flushMicrotasks()

    expect(store.pendingQuestion(first.sessionId)).toBeUndefined()
    expect(store.requireTurn(first.id).state).toBe('interrupted')
    expect(store.requireTurn(second.id).state).toBe('running')
    expect(store.eventsAfter(first.sessionId, 0)).toContainEqual(expect.objectContaining({
      type: 'ask_user_question.closed',
      data: { questionId: question.id, reason: 'superseded' },
    }))

    calls[1]!.onDone({ status: 'succeeded' })
    await flushMicrotasks()
  })

  it('turns question cancellation into a durable user stop', async () => {
    const turn = submitPrompt('cancel-question').turn
    await flushMicrotasks()
    const answers = calls[0]!.host.waitForUserAnswers([{
      question: 'Choose a density',
      options: [{ label: 'Comfortable' }, { label: 'Compact' }],
    }])
    const rejected = expect(answers).rejects.toMatchObject({ code: 'ASK_USER_CANCELLED' })
    const question = store.pendingQuestion(turn.sessionId)!

    await expect(coordinator.cancelQuestion({
      sessionId: turn.sessionId,
      questionId: question.id,
    })).resolves.toBe(true)
    await rejected

    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'cancelled',
      recoveryMode: 'none',
    })
    expect(runtimeState.hasRun(turn.sessionId)).toBe(false)
  })

  it('cleans up durable and in-memory questions when the Agent exits while waiting', async () => {
    const turn = submitPrompt('terminal-while-waiting').turn
    await flushMicrotasks()
    const answers = calls[0]!.host.waitForUserAnswers([{
      question: 'Choose a density',
      options: [{ label: 'Comfortable' }, { label: 'Compact' }],
    }])
    const rejected = expect(answers).rejects.toMatchObject({ code: 'ASK_USER_CANCELLED' })
    const question = store.pendingQuestion(turn.sessionId)!

    calls[0]!.onDone({
      status: 'failed',
      failure: { kind: 'agent_error', message: 'Agent exited unexpectedly' },
    })

    await rejected
    expect(store.pendingQuestion(turn.sessionId)).toBeUndefined()
    expect(runtimeState.hasQuestion(question.id)).toBe(false)
    expect(runtimeState.hasRun(turn.sessionId)).toBe(false)
    expect(store.requireTurn(turn.id).state).toBe('failed')
  })

  it.each([
    {
      name: 'success',
      result: { status: 'succeeded' } satisfies AgentRunDoneResult,
      expectedState: 'succeeded',
      expectedRecovery: 'none',
    },
    {
      name: 'tool loop',
      result: {
        status: 'failed',
        failure: { kind: 'tool_loop', message: 'Repeated failure' },
      } satisfies AgentRunDoneResult,
      expectedState: 'failed',
      expectedRecovery: 'requires_user_input',
    },
    {
      name: 'question timeout',
      result: {
        status: 'failed',
        failure: { kind: 'question_timeout', message: 'Question timed out' },
      } satisfies AgentRunDoneResult,
      expectedState: 'failed',
      expectedRecovery: 'requires_user_input',
    },
    {
      name: 'API failure without provider identity',
      result: {
        status: 'failed',
        failure: { kind: 'api_error', message: 'Unavailable' },
      } satisfies AgentRunDoneResult,
      expectedState: 'failed',
      expectedRecovery: 'restart_with_context',
    },
    {
      name: 'API failure with provider identity',
      result: {
        status: 'failed',
        providerSessionId: 'provider-session-1',
        failure: { kind: 'api_error', message: 'Unavailable' },
      } satisfies AgentRunDoneResult,
      expectedState: 'failed',
      expectedRecovery: 'resume',
    },
  ])('maps $name to a durable terminal and recovery state', async ({
    result,
    expectedState,
    expectedRecovery,
  }) => {
    const { turn } = submitPrompt(`terminal-${expectedRecovery}`)
    await flushMicrotasks()

    calls[0]!.onDone(result)

    expect(store.requireTurn(turn.id)).toMatchObject({
      state: expectedState,
      recoveryMode: expectedRecovery,
    })
    await flushMicrotasks()
  })

  it.each([
    {
      name: 'without provider identity',
      providerSessionId: undefined,
      expectedRecovery: 'restart_with_context',
    },
    {
      name: 'with provider identity',
      providerSessionId: 'provider-completion-incomplete',
      expectedRecovery: 'resume',
    },
  ])('maps completion_incomplete $name to a recoverable public result', async ({
    providerSessionId,
    expectedRecovery,
  }) => {
    const { turn } = submitPrompt(`completion-incomplete-${expectedRecovery}`)
    await flushMicrotasks()

    calls[0]!.onDone({
      status: 'failed',
      ...(providerSessionId ? { providerSessionId } : {}),
      failure: {
        kind: 'completion_incomplete',
        message: '设计交付尚未通过最终校验',
        detail: 'private host completion diagnostics',
      },
    })

    expect(store.requireTurn(turn.id)).toMatchObject({
      state: 'failed',
      recoveryMode: expectedRecovery,
      resultReason: 'completion_incomplete',
      failure: {
        kind: 'completion_incomplete',
        message: '任务未满足平台交付条件',
        detail: expect.stringContaining('private host completion diagnostics'),
      },
    })
    const bootstrap = store.bootstrap(turn.sessionId)
    expect(bootstrap.session).toMatchObject({
      lastResult: {
        outcome: 'error',
        reason: 'completion_incomplete',
        message: '任务未满足平台交付条件',
      },
      recovery: { turnId: turn.id, mode: expectedRecovery },
    })
    expect(bootstrap.turns[0]).toMatchObject({
      state: 'failed',
      recoveryMode: expectedRecovery,
      failure: {
        kind: 'completion_incomplete',
        message: '任务未满足平台交付条件',
      },
    })
    expect(JSON.stringify(bootstrap)).not.toContain('private host completion diagnostics')
    await flushMicrotasks()
  })
})

function coordinatorWithRunner(
  runAgent: (options: AgentRunOptions) => AgentRunHandle,
  interruptTimeoutMs = TEST_TIMEOUT_MS,
  revisions?: {
    capture: ReturnType<typeof vi.fn>
    preparePublication: ReturnType<typeof vi.fn>
    commitPublication: ReturnType<typeof vi.fn>
  },
  canvasGenerations?: Pick<CanvasGenerationService, 'declare' | 'prepareRecovery'>,
  telemetry?: TurnTelemetry,
): RunCoordinator {
  return new RunCoordinator({
    store,
    runtimeState,
    events: { notify: vi.fn() },
    config: {
      interruptTimeoutMs,
      questionTimeoutMs: TEST_TIMEOUT_MS,
      maxRestartContextBytes: 1024 * 1024,
      maxRestartContextTurns: 32,
      observability: {
        enabled: Boolean(telemetry),
        collectorEndpoint: 'http://127.0.0.1:4318',
        serviceName: 'design-agent-server-test',
        serviceVersion: 'test',
        deploymentEnvironment: 'test',
        traceSampleRatio: 1,
        scheduledDelayMs: 1_000,
        exportTimeoutMs: 1_000,
        maxQueueSize: 32,
        maxExportBatchSize: 16,
      },
      agentExecution: DEFAULT_AGENT_EXECUTION_CONFIG,
    },
    runAgent,
    revisions,
    canvasGenerations,
    telemetry,
  })
}

function submitPrompt(requestId: string) {
  const session = store.createSession({
    title: 'Test',
    workspacePath: join(root, requestId),
  })
  return coordinator.submit({
    sessionId: session.id,
    requestId,
    intent: {
      type: 'prompt',
      task: { kind: 'design', prompt: 'Build a page', skillId: 'od-craft' },
    },
  })
}

function interruptibleHandle(options: AgentRunOptions): AgentRunHandle {
  let status: AgentRunHandle['status'] = 'running'
  let settle!: () => void
  const settled = new Promise<void>((resolve) => { settle = resolve })
  const interrupt = vi.fn(async (reason: AbortReason = 'user') => {
    status = 'stopping'
    options.onDone({ status: 'interrupted', reason })
    status = 'done'
    settle()
  })
  return {
    interrupt,
    terminate: interrupt,
    get status() { return status },
    settled,
  }
}

function stubbornHandle(
  terminate: (reason?: AbortReason) => Promise<void>,
): AgentRunHandle {
  const never = new Promise<void>(() => {})
  return {
    interrupt: vi.fn(async () => never),
    terminate,
    status: 'running',
    settled: never,
  }
}

function passiveHandle(): AgentRunHandle {
  return {
    interrupt: vi.fn(async () => {}),
    terminate: vi.fn(async () => {}),
    status: 'running',
    settled: Promise.resolve(),
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

class RecordingTurnTelemetry extends TurnTelemetry {
  readonly actions: Array<Record<string, unknown>> = []
  inContext = false

  constructor() {
    super({
      enabled: false,
      collectorEndpoint: 'http://127.0.0.1:4318',
      serviceName: 'design-agent-server-test',
      serviceVersion: 'test',
      deploymentEnvironment: 'test',
      traceSampleRatio: 1,
      scheduledDelayMs: 1_000,
      exportTimeoutMs: 1_000,
      maxQueueSize: 32,
      maxExportBatchSize: 16,
    })
  }

  override startTurn(input: Parameters<TurnTelemetry['startTurn']>[0]) {
    this.actions.push({ type: 'start', turnId: input.turnId })
    return {
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      run: <T>(operation: () => T): T => {
        this.inContext = true
        try {
          return operation()
        } finally {
          this.inContext = false
        }
      },
    }
  }

  override recordRunStatus(
    _turnId: string,
    status: Parameters<TurnTelemetry['recordRunStatus']>[1],
  ): void {
    this.actions.push({
      type: 'status',
      attempt: status.retry?.attempt,
    })
  }

  override setProviderSessionId(_turnId: string, providerSessionId: string): void {
    this.actions.push({ type: 'provider', providerSessionId })
  }

  override finishTurn(
    _turnId: string,
    result: Parameters<TurnTelemetry['finishTurn']>[1],
  ): void {
    this.actions.push({
      type: 'finish',
      state: result.state,
      resultReason: result.resultReason,
      inContext: this.inContext,
    })
  }
}
