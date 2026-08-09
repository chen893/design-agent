import {
  type AgentExecutionConfig,
  type AgentHost,
  type AgentRunDoneResult,
  type AgentRunHandle,
  type AgentRunOptions,
} from '@design-agent/agent-core'
import {
  type AskUserQuestionItem,
  type CanvasGenerationIntent,
  type SessionResultReason,
} from '@design-agent/shared'
import type { AgentRuntimeState } from './agent-state.js'
import { buildAgentTask } from './agent-task.js'
import type { RuntimeTurn } from './runtime-records.js'
import {
  AgentEventBudgetExceededError,
  RuntimeStore,
  type AdmitTurnInput,
} from './runtime-store.js'
import { recoveryModeForResult, sanitizeRunFailure } from './runtime-terminal-policy.js'
import type { CanvasArtifactSession, CanvasArtifactStore } from './canvas-revisions.js'
import type { CanvasGenerationService } from './canvas-generation-service.js'
import type { RuntimeConfig } from './runtime-config.js'
import type { TurnTelemetry, TurnTraceResult } from './turn-telemetry.js'

type AgentRunner = (options: AgentRunOptions) => AgentRunHandle

interface EventNotifier {
  notify(sessionId: string): void
}

interface CoordinatorConfig {
  interruptTimeoutMs: number
  questionTimeoutMs: number
  maxRestartContextBytes: number
  maxRestartContextTurns: number
  agentExecution: AgentExecutionConfig
  observability: RuntimeConfig['observability']
}

type PendingFinalization =
  | { kind: 'done'; turn: RuntimeTurn; result: AgentRunDoneResult }
  | { kind: 'start_failure'; turn: RuntimeTurn; error: Error }

export interface RunCoordinatorDependencies {
  store: RuntimeStore
  runtimeState: AgentRuntimeState
  events: EventNotifier
  config: CoordinatorConfig
  runAgent: AgentRunner
  revisions?: Pick<
    CanvasArtifactStore,
    'capture' | 'preparePublication' | 'commitPublication'
  >
  canvasGenerations?: Pick<CanvasGenerationService, 'declare' | 'prepareRecovery'>
  telemetry?: TurnTelemetry
}

export class RunCoordinator {
  private shuttingDown = false
  /**
   * Terminal decisions survive a transient store failure. Keeping them by
   * turn ID prevents a later stop/submit callback from inventing a different
   * outcome, and gives pump() an explicit retry point for synchronous runners
   * whose delivery fence has already settled.
   */
  private readonly pendingFinalizations = new Map<string, PendingFinalization>()
  /**
   * Process-local cache of dynamic guidance already appended to a Provider
   * conversation. After a Server restart the first resumed turn injects it
   * again, which is conservative and avoids a runtime schema migration.
   */
  private readonly providerContextIdentities = new Map<string, string>()

  constructor(private readonly dependencies: RunCoordinatorDependencies) {}

  beginShutdown(): void {
    this.shuttingDown = true
  }

  async shutdownActiveRuns(): Promise<string[]> {
    this.beginShutdown()
    const runs = this.dependencies.runtimeState.activeRuns()
    for (const run of runs) {
      const active = this.dependencies.store.activeTurn(run.sessionId)
      if (active?.id !== run.runId) continue
      this.dependencies.store.markTurnStopping(run.runId, 'shutdown')
      this.closePendingQuestion(run.sessionId, 'cancelled')
    }
    const results = await Promise.allSettled(runs.map(({ sessionId }) => (
      this.interruptAndFinalize(sessionId, 'shutdown')
    )))
    const failures = results.flatMap((result) => (
      result.status === 'rejected' ? [result.reason] : []
    ))
    if (failures.length > 0) {
      throw new AggregateError(failures, 'One or more agent runs could not be terminated')
    }
    return runs.map(({ sessionId }) => sessionId)
  }

  hasActiveRun(sessionId: string): boolean {
    return this.dependencies.runtimeState.hasRun(sessionId)
  }

  submit(input: AdmitTurnInput): ReturnType<RuntimeStore['admitTurn']> {
    if (this.shuttingDown) throw new Error('Runtime coordinator is shutting down')
    const result = this.dependencies.store.admitTurn(input)
    if (result.admitted) {
      this.notify(input.sessionId)
      void this.pump(input.sessionId)
    }
    return result
  }

  async stop(sessionId: string, turnId: string): Promise<boolean> {
    const active = this.dependencies.store.activeTurn(sessionId)
    if (!active || active.id !== turnId) return false
    this.dependencies.store.markTurnStopping(turnId, 'user')
    this.closePendingQuestion(sessionId, 'cancelled')
    await this.interruptAndFinalize(sessionId, 'user')
    return true
  }

  async supersede(sessionId: string): Promise<void> {
    const run = this.dependencies.runtimeState.getRun(sessionId)
    if (!run || run.stopped) return
    const active = this.dependencies.store.activeTurn(sessionId)
    if (active?.id === run.runId) {
      this.dependencies.store.markTurnStopping(active.id, 'superseded')
      this.closePendingQuestion(sessionId, 'superseded')
    }
    await this.interruptAndFinalize(sessionId, 'superseded')
  }

  answerQuestion(input: {
    sessionId: string
    questionId: string
    answers: Array<{ itemId: string; values: string[] }>
  }): boolean {
    const { runtimeState, store } = this.dependencies
    if (!runtimeState.hasQuestion(input.questionId)) return false
    const question = store.getQuestion(input.questionId)
    if (
      !question
      || question.sessionId !== input.sessionId
    ) return false
    const accepted = store.answerQuestion(input.questionId, input.answers)
    if (!accepted) return false
    this.notify(accepted.question.sessionId)
    return runtimeState.resolveQuestion(
      input.questionId,
      accepted.sdkAnswers,
    )
  }

  async cancelQuestion(input: {
    sessionId: string
    questionId: string
  }): Promise<boolean> {
    const { runtimeState, store } = this.dependencies
    if (!runtimeState.hasQuestion(input.questionId)) return false
    const question = store.getQuestion(input.questionId)
    if (!question || question.sessionId !== input.sessionId) {
      return false
    }
    if (!store.closeQuestion(input.questionId, 'cancelled')) return false
    this.notify(input.sessionId)
    await this.interruptAndFinalize(input.sessionId, 'user')
    return true
  }

  async pump(sessionId: string): Promise<void> {
    const { runtimeState, store } = this.dependencies
    if (this.shuttingDown) return
    if (runtimeState.hasRun(sessionId)) {
      this.retryPendingFinalization(sessionId)
      return
    }
    const turn = store.claimNextTurn(sessionId)
    if (!turn) return
    this.notify(sessionId)
    if (store.canvasGenerationForTurn(turn.id)?.state === 'blocked') {
      store.finishTurn(turn.id, {
        state: 'failed',
        recoveryMode: 'restart_with_context',
        resultReason: 'completion_incomplete',
        failure: {
          kind: 'completion_incomplete',
          message: '所选设计稿未成功生成，当前任务尚不能开始',
        },
      })
      this.notify(sessionId)
      void this.pump(sessionId)
      return
    }

    try {
      const recovery = this.dependencies.canvasGenerations?.prepareRecovery(turn.id)
      if (recovery && recovery.status !== 'accepted') {
        store.finishTurn(turn.id, {
          state: 'failed',
          recoveryMode: 'restart_with_context',
          resultReason: 'completion_incomplete',
          failure: {
            kind: 'completion_incomplete',
            message: '原设计稿草稿无法安全恢复，请检查后重试',
          },
        })
        this.notify(sessionId)
        void this.pump(sessionId)
        return
      }
    } catch (error) {
      store.finishTurn(turn.id, {
        state: 'failed',
        recoveryMode: 'restart_with_context',
        resultReason: 'completion_incomplete',
        failure: {
          kind: 'completion_incomplete',
          message: '原设计稿草稿无法安全恢复，请检查后重试',
          detail: error instanceof Error ? error.message : String(error),
        },
      })
      this.notify(sessionId)
      void this.pump(sessionId)
      return
    }

    const run = runtimeState.claimRun(sessionId, turn.id)
    if (!run) {
      try {
        store.finishTurn(turn.id, {
          state: 'interrupted',
          recoveryMode: 'restart_with_context',
          resultReason: 'interrupted',
          summary: '运行协调器未能占用会话',
        })
      } catch (error) {
        // The claim race is unexpected, but a failed compensating write must
        // not become an unhandled rejection. The turn remains queued/active
        // and can be reconciled by the next pump or process restart.
        console.error(
          `[runtime] failed to persist unclaimed turn ${turn.id}:`,
          error instanceof Error ? error.message : String(error),
        )
      }
      this.notify(sessionId)
      return
    }

    try {
      this.startTurn(turn)
    } catch (error) {
      // A synchronous runner failure is a start failure. A terminal callback
      // can also be delivered synchronously by a test/double or an SDK adapter;
      // startTurn handles that path itself so a persistence error is not
      // misclassified as a second, synthetic start failure here.
      try {
        this.finalizeStartFailure(turn, error as Error)
      } catch (finalizationError) {
        // The durable turn is still active and the run slot remains claimed.
        // Keep the error observable without allowing the detached pump promise
        // to become an unhandled rejection; a later terminal callback or
        // explicit stop can retry the finalization lease.
        console.error(
          `[runtime] failed to persist startup failure for turn ${turn.id}:`,
          finalizationError instanceof Error ? finalizationError.message : String(finalizationError),
        )
      }
    }
  }

  private startTurn(turn: RuntimeTurn): void {
    const { runtimeState, runAgent, store, telemetry } = this.dependencies
    const session = store.requireSessionRecord(turn.sessionId)
    const taskContext = store.agentTaskContextForTurn(
      turn.id,
      this.dependencies.config.maxRestartContextTurns,
    )
    const task = buildAgentTask(turn, taskContext.turns, taskContext.answeredQuestions, {
      maxRestartContextBytes: this.dependencies.config.maxRestartContextBytes,
      sourceTruncated: taskContext.truncated,
    })
    const designSelection = task.taskKind === 'design'
      ? {
          designLibrary: task.designLibraryId ?? session.designLibrary,
          designSkillId: task.skillId,
        }
      : {}
    const host = this.hostForTurn(turn)
    let handleAttached = false
    let pendingResult: AgentRunDoneResult | undefined

    const turnTrace = telemetry?.startTurn({
      turnId: turn.id,
      sessionId: turn.sessionId,
      taskKind: task.taskKind,
      recoveryMode: turn.intent.type === 'recover' ? 'recover' : 'none',
      ...(task.taskKind === 'design' && task.skillId ? { skillId: task.skillId } : {}),
    })
    if (turnTrace) {
      store.setTurnTraceContext(turn.id, turnTrace.traceId, turnTrace.spanId)
    }
    store.markTurnRunning(turn.id)
    const startAgent = () => runAgent({
      sessionId: turn.sessionId,
      taskKind: task.taskKind,
      userMessage: task.prompt,
      canvasContext: this.canvasContextForTurn(turn),
      workspacePath: session.workspacePath,
      ...designSelection,
      providerSessionId: turn.providerSessionId,
      providerContextIdentity: turn.providerSessionId
        ? this.providerContextIdentities.get(
            providerContextKey(turn.sessionId, turn.providerSessionId),
          )
        : undefined,
      assistantMessageId: turn.assistantMessageId,
      host,
      executionConfig: this.dependencies.config.agentExecution,
      ...(this.dependencies.config.observability.enabled
        ? {
            telemetry: {
              collectorEndpoint: this.dependencies.config.observability.collectorEndpoint,
              serviceName: `${this.dependencies.config.observability.serviceName}-claude`,
              deploymentEnvironment: this.dependencies.config.observability.deploymentEnvironment,
              turnId: turn.id,
            },
          }
        : {}),
      onProviderSessionId: (providerSessionId) => {
        telemetry?.setProviderSessionId(turn.id, providerSessionId)
        this.persistProviderSessionId(turn, providerSessionId)
      },
      onDone: (result) => {
        const finalize = () => {
          if (!handleAttached) {
            pendingResult ??= result
            return
          }
          this.finalizeDone(turn, result)
        }
        if (turnTrace) turnTrace.run(finalize)
        else finalize()
      },
    })
    const handle = turnTrace ? turnTrace.run(startAgent) : startAgent()
    if (!runtimeState.attachHandle(turn.sessionId, turn.id, handle)) return
    handleAttached = true
    if (pendingResult) {
      const result = pendingResult
      pendingResult = undefined
      try {
        this.finalizeDone(turn, result)
      } catch (error) {
        // Do not let a synchronous terminal-delivery failure fall through to
        // pump()'s startup-failure handler. The original result remains the
        // only valid terminal decision and may be delivered again by the same
        // run after the persistence layer recovers.
        console.error(
          `[runtime] failed to persist synchronous terminal result for turn ${turn.id}:`,
          error instanceof Error ? error.message : String(error),
        )
      }
    }
  }

  private hostForTurn(turn: RuntimeTurn): AgentHost {
    return {
      emit: (event) => {
        try {
          if (event.type === 'canvas.page_generated') {
            this.dependencies.revisions?.capture(
              this.dependencies.store.requireSessionRecord(turn.sessionId),
              event.data,
            )
          }
          if (this.dependencies.store.recordAgentEvent(turn.id, event)) {
            this.notify(turn.sessionId)
          }
          if (event.type === 'run.status') {
            this.dependencies.telemetry?.recordRunStatus(turn.id, event.data)
          }
          return { accepted: true }
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          console.error(`[runtime] rejected Agent event for turn ${turn.id}:`, detail)
          return {
            accepted: false,
            reason: error instanceof AgentEventBudgetExceededError
              ? 'event_budget_exceeded'
              : 'event_rejected',
            detail,
          }
        }
      },
      waitForUserAnswers: (questions) => this.openQuestion(turn, questions),
      declareCanvasGenerationIntent: async (intent) => (
        this.declareCanvasGenerationIntent(turn, intent)
      ),
    }
  }

  private canvasContextForTurn(turn: RuntimeTurn): string | undefined {
    const generation = this.dependencies.store.canvasGenerationForTurn(turn.id)
    if (!generation) return undefined
    const allFrames = this.dependencies.store.listCanvasFrames(turn.sessionId)
    const frameById = new Map(allFrames.map((frame) => [frame.frameId, frame]))
    const frames = allFrames
      .filter((frame) => frame.status !== 'archived')
      .map((frame) => ({
        frameId: frame.frameId,
        title: frame.title,
        logicalPageId: frame.logicalPageId,
        projectId: frame.projectId,
        path: frame.path,
        status: frame.status,
        sectionId: frame.sectionId,
        parentFrameId: frame.parentFrameId,
        generationId: frame.generationId,
        baseSnapshotRevision: frame.baseSnapshotRevision,
        ...('snapshotRevision' in frame ? { snapshotRevision: frame.snapshotRevision } : {}),
        createdAt: frame.createdAt,
        updatedAt: frame.updatedAt,
      }))
    const sections = this.dependencies.store.listCanvasSections(turn.sessionId)
    const generationBatches = this.dependencies.store.listCanvasGenerations(turn.sessionId)
      .filter((batch) => batch.targets?.length)
      .map((batch) => {
        const frameIds = batch.targets!.map((target) => target.frameId)
        const unavailableFrameIds = frameIds.filter((frameId) => {
          const frame = frameById.get(frameId)
          return !frame || frame.status !== 'done'
        })
        return {
          generationId: batch.generationId,
          state: batch.state,
          frameIds,
          sectionIds: [...new Set(batch.targets!
            .flatMap((target) => target.sectionId ? [target.sectionId] : []))],
          isComplete: batch.state === 'succeeded' && unavailableFrameIds.length === 0,
          ...(unavailableFrameIds.length ? { unavailableFrameIds } : {}),
          createdAt: batch.createdAt,
          completedAt: batch.completedAt,
        }
      })
    return `<canvas_context selection_semantics="neutral" canvas_revision="${generation.canvasRevision}">
${JSON.stringify({
    attachments: generation.attachments,
    availableFrames: frames,
    sections,
    generationBatches,
  })}
</canvas_context>`
  }

  private async declareCanvasGenerationIntent(
    turn: RuntimeTurn,
    intent: CanvasGenerationIntent,
  ) {
    const service = this.dependencies.canvasGenerations
    if (!service) {
      return {
        status: 'rejected' as const,
        reason: 'Canvas generation is not configured for this runtime.',
      }
    }
    let result = service.declare({ turnId: turn.id, intent })
    this.notify(turn.sessionId)
    if (result.status !== 'confirmation_required') return result

    const answers = await this.openQuestion(turn, [this.canvasScopeQuestion(turn.sessionId, intent)])
    if (answers[0] !== '按此范围生成') {
      this.dependencies.store.markTurnStopping(turn.id, 'user')
      this.notify(turn.sessionId)
      void this.interruptAndFinalize(turn.sessionId, 'user').catch((error) => {
        console.error(
          `[runtime] failed to stop cancelled Canvas scope for turn ${turn.id}:`,
          error instanceof Error ? error.message : String(error),
        )
      })
      return { status: 'rejected' as const, reason: '用户取消了本次 Canvas 生成范围。' }
    }
    result = service.declare({
      turnId: turn.id,
      intent,
      scopeExpansionApproved: true,
    })
    this.notify(turn.sessionId)
    return result
  }

  private canvasScopeQuestion(
    sessionId: string,
    intent: CanvasGenerationIntent,
  ): AskUserQuestionItem {
    const frameById = new Map(
      this.dependencies.store.listCanvasFrames(sessionId)
        .map((frame) => [frame.frameId, frame]),
    )
    const references = intent.references
      .map((reference) => frameById.get(reference.frameId)?.title ?? reference.frameId)
    const bases = intent.outputs.flatMap((output) => output.basedOn
      ? [frameById.get(output.basedOn.frameId)?.title ?? output.basedOn.frameId]
      : [])
    const scope = [
      references.length ? `参考：${references.join('、')}` : '',
      bases.length ? `基于：${bases.join('、')}` : '',
      `新增 ${intent.outputs.length} 个 Frame`,
    ].filter(Boolean).join('；')
    return {
      header: '确认生成范围',
      question: `${scope}。是否继续？`,
      options: [
        { label: '按此范围生成', description: '创建隔离草稿，源设计稿保持不变。' },
        { label: '取消', description: '不创建任何新设计稿。' },
      ],
    }
  }

  private openQuestion(turn: RuntimeTurn, items: AskUserQuestionItem[]): Promise<string[]> {
    const { config, runtimeState, store } = this.dependencies
    const question = store.openQuestion(
      turn.id,
      items,
      Date.now() + config.questionTimeoutMs,
    )
    this.notify(turn.sessionId)
    return runtimeState.waitForQuestion({
      questionId: question.id,
      sessionId: turn.sessionId,
      timeoutMs: config.questionTimeoutMs,
      onTimeout: () => {
        if (store.closeQuestion(question.id, 'timeout')) {
          this.notify(turn.sessionId)
        }
      },
    })
  }

  private finalizeDone(turn: RuntimeTurn, result: AgentRunDoneResult): void {
    const { runtimeState, store } = this.dependencies
    // A terminal callback can arrive while graceful interruption is still in
    // flight. Persist the provider identity as soon as it is observed, but
    // only for the currently owned run; the final-state lease below still
    // waits for stop confirmation before committing the turn.
    const ownedRun = runtimeState.getRun(turn.sessionId)
    if (!ownedRun || ownedRun.runId !== turn.id) return
    const pending = this.pendingFinalizations.get(turn.id)
    const effectiveResult = pending?.kind === 'done' ? pending.result : result
    if (effectiveResult.providerSessionId) {
      try {
        this.persistProviderSessionId(turn, effectiveResult.providerSessionId)
      } catch (error) {
        this.pendingFinalizations.set(turn.id, {
          kind: 'done',
          turn,
          result: effectiveResult,
        })
        console.error(
          `[runtime] provider session persistence failed for turn ${turn.id}:`,
          error instanceof Error ? error.message : String(error),
        )
        throw error
      }
    }
    const run = this.acquireFinalization(turn)
    if (!run) return
    let publicationSession: CanvasArtifactSession | undefined
    let appliedProviderContext: { key: string; identity: string } | undefined
    let telemetryResult: TurnTraceResult | undefined
    try {
      const interruptedByHost = run.superseded || run.interruptReason === 'shutdown'
      const state = run.stopped
        ? 'cancelled' as const
        : interruptedByHost || effectiveResult.status === 'interrupted'
          ? 'interrupted' as const
          : effectiveResult.status === 'failed'
            ? 'failed' as const
            : 'succeeded' as const
      const providerSessionId = effectiveResult.providerSessionId
        ?? store.requireTurn(turn.id).providerSessionId
      const recoveryMode = recoveryModeForResult({
        state,
        providerSessionId,
        failureKind: state === 'failed' && effectiveResult.status === 'failed'
          ? effectiveResult.failure.kind
          : undefined,
      })
      if (state === 'succeeded') {
        publicationSession = store.requireSessionRecord(turn.sessionId)
        this.dependencies.revisions?.preparePublication(publicationSession, turn.id)
      }
      const resultReason = resultReasonFor({
        state,
        result: effectiveResult,
        interruptReason: run.interruptReason,
      })
      store.finishTurn(turn.id, {
        state,
        providerSessionId,
        recoveryMode,
        resultReason,
        summary: effectiveResult.summary,
        ...(state === 'failed' && effectiveResult.status === 'failed'
          ? { failure: sanitizeRunFailure(effectiveResult.failure) }
          : {}),
      })
      telemetryResult = {
        state,
        resultReason,
        ...(providerSessionId ? { providerSessionId } : {}),
        ...(state === 'failed' && effectiveResult.status === 'failed'
          ? { failureKind: effectiveResult.failure.kind }
          : {}),
      }
      if (
        state === 'succeeded'
        && providerSessionId
        && effectiveResult.providerContextIdentity
      ) {
        appliedProviderContext = {
          key: providerContextKey(turn.sessionId, providerSessionId),
          identity: effectiveResult.providerContextIdentity,
        }
      }
    } catch (error) {
      // Never release a slot for a result that was not durably committed. The
      // rollback is guarded by session + run ID, so a late old callback cannot
      // alter a successor that has already claimed the session. Re-arm the
      // same owner in finalizing state: a later callback can take the explicit
      // retry lease, while no successor can start against an active turn.
      this.pendingFinalizations.set(turn.id, {
        kind: 'done',
        turn,
        result: effectiveResult,
      })
      this.rearmFinalizationAfterFailure(turn)
      console.error(
        `[runtime] terminal finalization failed for turn ${turn.id}:`,
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
    if (telemetryResult) this.dependencies.telemetry?.finishTurn(turn.id, telemetryResult)
    if (appliedProviderContext) {
      this.providerContextIdentities.set(
        appliedProviderContext.key,
        appliedProviderContext.identity,
      )
    }
    if (publicationSession && this.dependencies.revisions) {
      try {
        this.dependencies.revisions.commitPublication(publicationSession, turn.id)
      } catch (error) {
        console.error(
          `[runtime] checkpoint publication commit deferred for turn ${turn.id}:`,
          error instanceof Error ? error.message : String(error),
        )
      }
    }
    this.pendingFinalizations.delete(turn.id)
    this.releaseAndContinue(turn)
  }

  private finalizeStartFailure(turn: RuntimeTurn, error: Error): void {
    const { runtimeState, store } = this.dependencies
    const pending = this.pendingFinalizations.get(turn.id)
    if (pending?.kind === 'done') {
      this.finalizeDone(turn, pending.result)
      return
    }
    const effectiveError = pending?.kind === 'start_failure' ? pending.error : error
    const run = this.acquireFinalization(turn)
    if (!run) return
    let telemetryResult: TurnTraceResult | undefined
    try {
      const interrupted = run.stopped || run.superseded || run.interruptReason === 'shutdown'
      const state = run.stopped
        ? 'cancelled' as const
        : interrupted
          ? 'interrupted' as const
          : 'failed' as const
      const providerSessionId = store.requireTurn(turn.id).providerSessionId
      const resultReason = state === 'cancelled'
        ? 'user_stop' as const
        : state === 'interrupted'
          ? run.interruptReason === 'shutdown' ? 'shutdown' as const : 'superseded' as const
          : 'start_failed' as const
      store.finishTurn(turn.id, {
        state,
        providerSessionId,
        recoveryMode: recoveryModeForResult({
          state,
          providerSessionId,
          failureKind: interrupted ? undefined : 'start_failed',
        }),
        resultReason,
        summary: interrupted ? undefined : 'Agent 启动失败',
        ...(!interrupted
          ? {
              failure: {
                kind: 'start_failed',
                message: 'Agent 启动失败',
                detail: effectiveError.message,
              },
            }
          : {}),
      })
      telemetryResult = {
        state,
        resultReason,
        ...(providerSessionId ? { providerSessionId } : {}),
        ...(!interrupted ? { failureKind: 'start_failed' } : {}),
      }
    } catch (finalizationError) {
      this.pendingFinalizations.set(turn.id, {
        kind: 'start_failure',
        turn,
        error: effectiveError,
      })
      this.rearmFinalizationAfterFailure(turn)
      console.error(
        `[runtime] startup failure finalization failed for turn ${turn.id}:`,
        finalizationError instanceof Error ? finalizationError.message : String(finalizationError),
      )
      throw finalizationError
    }
    if (telemetryResult) this.dependencies.telemetry?.finishTurn(turn.id, telemetryResult)
    this.pendingFinalizations.delete(turn.id)
    this.releaseAndContinue(turn)
  }

  private retryPendingFinalization(sessionId: string): void {
    const activeRunId = this.dependencies.runtimeState.getRun(sessionId)?.runId
    const pending = [...this.pendingFinalizations.values()]
      .find((candidate) => (
        candidate.turn.sessionId === sessionId
        && candidate.turn.id === activeRunId
      ))
    if (!pending) return
    try {
      if (pending.kind === 'done') {
        this.finalizeDone(pending.turn, pending.result)
      } else {
        this.finalizeStartFailure(pending.turn, pending.error)
      }
    } catch (error) {
      console.error(
        `[runtime] pending finalization retry failed for turn ${pending.turn.id}:`,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  /**
   * Acquire a terminal write lease for this exact run. A duplicate callback
   * after a transient persistence failure may retry the same lease; a callback
   * from an older run cannot acquire either branch once a successor is active.
   */
  private acquireFinalization(turn: RuntimeTurn) {
    const { runtimeState } = this.dependencies
    return runtimeState.beginFinalization(turn.sessionId, turn.id)
      ?? runtimeState.retryFinalization(turn.sessionId, turn.id)
  }

  private rearmFinalizationAfterFailure(turn: RuntimeTurn): void {
    const { runtimeState } = this.dependencies
    if (!runtimeState.abortFinalization(turn.sessionId, turn.id)) return
    if (!runtimeState.beginFinalization(turn.sessionId, turn.id)) {
      console.error(`[runtime] could not re-arm finalization for turn ${turn.id}`)
    }
  }

  private closePendingQuestion(sessionId: string, reason: 'cancelled' | 'superseded'): void {
    const question = this.dependencies.store.pendingQuestion(sessionId)
    if (!question) return
    if (this.dependencies.store.closeQuestion(question.id, reason)) {
      this.notify(sessionId)
    }
  }

  private releaseAndContinue(turn: RuntimeTurn): void {
    const released = this.dependencies.runtimeState.releaseRun(turn.sessionId, turn.id)
    if (!released) {
      console.warn(`[runtime] skipped release for stale run ${turn.id}`)
      return
    }
    this.notify(turn.sessionId)
    void this.pump(turn.sessionId)
  }

  private async interruptAndFinalize(
    sessionId: string,
    reason: 'user' | 'superseded' | 'shutdown',
  ): Promise<void> {
    const interruption = await this.dependencies.runtimeState.interruptRun(
      sessionId,
      reason,
      this.dependencies.config.interruptTimeoutMs,
    )
    if (!interruption) return
    const turn = this.dependencies.store.getTurn(interruption.runId)
    if (!turn) return
    this.finalizeDone(turn, { status: 'interrupted', reason })
  }

  private notify(sessionId: string): void {
    this.dependencies.events.notify(sessionId)
  }

  private persistProviderSessionId(turn: RuntimeTurn, providerSessionId: string): void {
    const activeRun = this.dependencies.runtimeState.getRun(turn.sessionId)
    if (activeRun?.runId !== turn.id) return
    const current = this.dependencies.store.getTurn(turn.id)
    if (!current || isTerminalTurn(current)) return
    this.dependencies.store.updateProviderSessionId(turn.id, providerSessionId)
  }
}

function providerContextKey(sessionId: string, providerSessionId: string): string {
  return `${sessionId}:${providerSessionId}`
}

function isTerminalTurn(turn: RuntimeTurn): boolean {
  return turn.state === 'succeeded'
    || turn.state === 'cancelled'
    || turn.state === 'failed'
    || turn.state === 'interrupted'
}

function resultReasonFor(input: {
  state: 'succeeded' | 'cancelled' | 'failed' | 'interrupted'
  result: AgentRunDoneResult
  interruptReason?: string
}): SessionResultReason {
  if (input.state === 'succeeded') return 'success'
  if (input.state === 'cancelled') return 'user_stop'
  if (input.state === 'failed' && input.result.status === 'failed') {
    return input.result.failure.kind
  }
  if (input.interruptReason === 'shutdown' || input.interruptReason === 'superseded') {
    return input.interruptReason
  }
  if (
    input.result.status === 'interrupted'
    && (input.result.reason === 'shutdown' || input.result.reason === 'superseded')
  ) {
    return input.result.reason
  }
  return 'interrupted'
}
