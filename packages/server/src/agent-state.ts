import type { AbortReason, AgentRunHandle } from '@design-agent/agent-core'
import { AppError, appError } from '@design-agent/shared'

export interface RunningAgent {
  runId: string
  status: 'starting' | 'running' | 'stopping' | 'terminating' | 'finalizing' | 'done'
  startedAt: number
  stopped: boolean
  superseded: boolean
  stopConfirmed: boolean
  interruptReason?: AbortReason
  handle?: AgentRunHandle
  stopAttempt?: Promise<RunInterruption>
  handleReady: Promise<AgentRunHandle | null>
  resolveHandle: (handle: AgentRunHandle | null) => void
  /** The activity state to restore when durable finalization fails. */
  finalizationOrigin?: Exclude<RunningAgent['status'], 'finalizing' | 'done'>
}

export interface RunInterruption {
  runId: string
  forced: boolean
}

interface PendingQuestion {
  questionId: string
  sessionId: string
  resolve: (answers: string[]) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  onTimeout?: () => void
}

export class AgentRuntimeState {
  private readonly runs = new Map<string, RunningAgent>()
  private readonly questions = new Map<string, PendingQuestion>()

  hasRun(sessionId: string): boolean {
    return this.runs.has(sessionId)
  }

  getRun(sessionId: string): RunningAgent | undefined {
    return this.runs.get(sessionId)
  }

  activeRuns(): Array<{ sessionId: string; runId: string }> {
    return [...this.runs].map(([sessionId, run]) => ({ sessionId, runId: run.runId }))
  }

  claimRun(sessionId: string, runId: string): RunningAgent | undefined {
    if (this.runs.has(sessionId)) return undefined
    let resolveHandle!: (handle: AgentRunHandle | null) => void
    const run: RunningAgent = {
      runId,
      status: 'starting',
      startedAt: Date.now(),
      stopped: false,
      superseded: false,
      stopConfirmed: false,
      handleReady: new Promise((resolve) => { resolveHandle = resolve }),
      resolveHandle,
    }
    this.runs.set(sessionId, run)
    return run
  }

  attachHandle(sessionId: string, runId: string, handle: AgentRunHandle): boolean {
    const run = this.matchingRun(sessionId, runId)
    if (!run) {
      void handle.terminate('shutdown').catch((error) => {
        console.warn(`[agent-state] failed to stop orphan run ${runId}:`, error)
      })
      return false
    }
    run.handle = handle
    if (run.status === 'starting') run.status = 'running'
    run.resolveHandle(handle)
    return true
  }

  beginFinalization(sessionId: string, runId: string): RunningAgent | undefined {
    const run = this.matchingRun(sessionId, runId)
    if (!run || run.status === 'done') return undefined
    // Finalization is a compare-and-set transition. A duplicate terminal
    // callback must use retryFinalization() instead of racing the first writer.
    if (run.status === 'finalizing') return undefined
    if (
      (run.status === 'stopping' || run.status === 'terminating')
      && !run.stopConfirmed
    ) return undefined
    run.finalizationOrigin = run.status
    run.status = 'finalizing'
    return run
  }

  /** Acquire the same run's finalization lease after a partial/retryable write. */
  retryFinalization(sessionId: string, runId: string): RunningAgent | undefined {
    const run = this.matchingRun(sessionId, runId)
    return run?.status === 'finalizing' ? run : undefined
  }

  /**
   * Release an unfinished finalization lease without touching another run.
   * The active slot intentionally remains claimed, so a successor cannot
   * start while the durable turn is still active.
   */
  abortFinalization(sessionId: string, runId: string): boolean {
    const run = this.matchingRun(sessionId, runId)
    if (!run || run.status !== 'finalizing') return false
    run.status = run.finalizationOrigin ?? 'running'
    run.finalizationOrigin = undefined
    return true
  }

  releaseRun(sessionId: string, runId: string): boolean {
    const run = this.matchingRun(sessionId, runId)
    if (!run) return false
    run.status = 'done'
    run.finalizationOrigin = undefined
    run.resolveHandle(run.handle ?? null)
    this.rejectQuestionsForSession(sessionId, 'run_finished')
    this.runs.delete(sessionId)
    return true
  }

  async interruptRun(
    sessionId: string,
    reason: AbortReason,
    timeoutMs: number,
  ): Promise<RunInterruption | undefined> {
    const run = this.runs.get(sessionId)
    if (!run) return
    if (run.status !== 'terminating') run.status = 'stopping'
    run.interruptReason ??= reason
    run.stopped ||= reason === 'user'
    run.superseded ||= reason === 'superseded'

    // Permission callbacks are in-memory control channels. Release them before
    // waiting for the SDK so an interrupted AskUserQuestion cannot deadlock a run.
    this.rejectQuestionsForSession(sessionId, reason)

    if (run.stopAttempt) return run.stopAttempt
    const stopAttempt = this.stopRun(run, reason, timeoutMs)
    run.stopAttempt = stopAttempt
    try {
      return await stopAttempt
    } catch (error) {
      if (run.stopAttempt === stopAttempt) run.stopAttempt = undefined
      throw error
    }
  }

  waitForQuestion(input: {
    questionId: string
    sessionId: string
    timeoutMs: number
    onTimeout?: () => void
  }): Promise<string[]> {
    if (this.questions.has(input.questionId)) {
      throw new Error(`Question resolver already exists: ${input.questionId}`)
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.questions.get(input.questionId)
        if (pending?.timer !== timer) return
        this.questions.delete(input.questionId)
        try {
          pending.onTimeout?.()
        } catch (error) {
          console.warn('[agent-state] failed to persist question timeout:', error)
        } finally {
          reject(new AppError(appError('ASK_USER_TIMEOUT')))
        }
      }, input.timeoutMs)
      const pending = { ...input, resolve, reject, timer }
      this.questions.set(input.questionId, pending)
    })
  }

  hasQuestion(questionId: string): boolean {
    return this.questions.has(questionId)
  }

  resolveQuestion(questionId: string, answers: string[]): boolean {
    const pending = this.questions.get(questionId)
    if (!pending) return false
    this.questions.delete(questionId)
    clearTimeout(pending.timer)
    pending.resolve(answers)
    return true
  }

  rejectQuestion(questionId: string, reason: string): boolean {
    const pending = this.questions.get(questionId)
    if (!pending) return false
    this.questions.delete(questionId)
    clearTimeout(pending.timer)
    pending.reject(new AppError(appError('ASK_USER_CANCELLED'), { reason }))
    return true
  }

  private rejectQuestionsForSession(sessionId: string, reason: string): void {
    for (const [questionId, pending] of this.questions) {
      if (pending.sessionId !== sessionId) continue
      this.rejectQuestion(questionId, reason)
    }
  }

  private matchingRun(sessionId: string, runId: string): RunningAgent | undefined {
    const run = this.runs.get(sessionId)
    return run?.runId === runId ? run : undefined
  }

  private async stopRun(
    run: RunningAgent,
    reason: AbortReason,
    timeoutMs: number,
  ): Promise<RunInterruption> {
    if (run.status === 'terminating') return this.forceStop(run, reason)
    try {
      await withTimeout(this.gracefullyStop(run, reason), timeoutMs)
      run.stopConfirmed = true
      return { runId: run.runId, forced: false }
    } catch {
      if (run.status === 'done') return { runId: run.runId, forced: false }
      run.status = 'terminating'
      return this.forceStop(run, reason)
    }
  }

  private async forceStop(run: RunningAgent, reason: AbortReason): Promise<RunInterruption> {
    const handle = run.handle ?? await run.handleReady
    if (handle) await handle.terminate(reason)
    run.stopConfirmed = true
    return { runId: run.runId, forced: true }
  }

  private async gracefullyStop(run: RunningAgent, reason: AbortReason): Promise<void> {
    const handle = run.handle ?? await run.handleReady
    if (handle) await handle.interrupt(reason)
  }
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`operation timeout after ${timeoutMs}ms`)),
      timeoutMs,
    )
    void operation.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
