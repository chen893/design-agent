import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentRuntimeState } from '../src/agent-state'
import type { AgentRunHandle } from '@design-agent/agent-core'

let runtimeState: AgentRuntimeState

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function handle(overrides: Partial<AgentRunHandle> = {}): AgentRunHandle {
  return {
    interrupt: vi.fn(async () => {}),
    terminate: vi.fn(async () => {}),
    status: 'running',
    settled: Promise.resolve(),
    ...overrides,
  }
}

beforeEach(() => {
  runtimeState = new AgentRuntimeState()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
describe('run slots', () => {
  it('claims a caller-provided turn identity and rejects duplicates', () => {
    const first = runtimeState.claimRun('s1', 'turn-1')
    expect(first).toMatchObject({ runId: 'turn-1', status: 'starting' })
    expect(runtimeState.claimRun('s1', 'turn-2')).toBeUndefined()
  })

  it('does not let an old finalizer release a successor', () => {
    const first = runtimeState.claimRun('s1', 'turn-1')!
    expect(runtimeState.beginFinalization('s1', first.runId)).toBe(first)
    expect(runtimeState.releaseRun('s1', first.runId)).toBe(true)

    const second = runtimeState.claimRun('s1', 'turn-2')!
    expect(runtimeState.releaseRun('s1', first.runId)).toBe(false)
    expect(runtimeState.getRun('s1')?.runId).toBe(second.runId)
  })

  it('gives duplicate terminal callbacks an explicit retry lease', () => {
    const first = runtimeState.claimRun('s1', 'turn-1')!
    runtimeState.attachHandle('s1', first.runId, handle())

    expect(runtimeState.beginFinalization('s1', first.runId)).toBe(first)
    expect(runtimeState.beginFinalization('s1', first.runId)).toBeUndefined()
    expect(runtimeState.retryFinalization('s1', first.runId)).toBe(first)

    expect(runtimeState.abortFinalization('s1', first.runId)).toBe(true)
    expect(runtimeState.getRun('s1')).toMatchObject({
      runId: first.runId,
      status: 'running',
    })

    // A stale abort/retry token cannot affect a successor after the first run
    // has been durably released and the slot has been claimed again.
    expect(runtimeState.beginFinalization('s1', first.runId)).toBe(first)
    expect(runtimeState.releaseRun('s1', first.runId)).toBe(true)
    const second = runtimeState.claimRun('s1', 'turn-2')!
    expect(runtimeState.abortFinalization('s1', first.runId)).toBe(false)
    expect(runtimeState.retryFinalization('s1', first.runId)).toBeUndefined()
    expect(runtimeState.getRun('s1')?.runId).toBe(second.runId)
  })

  it('force terminates an SDK run when graceful interruption times out', async () => {
    const never = new Promise<void>(() => {})
    const terminate = vi.fn(async () => {})
    const slot = runtimeState.claimRun('s1', 'turn-1')!
    runtimeState.attachHandle('s1', slot.runId, handle({
      interrupt: async () => never,
      terminate,
    }))

    await expect(runtimeState.interruptRun('s1', 'user', 5)).resolves.toMatchObject({
      runId: slot.runId,
      forced: true,
    })
    expect(terminate).toHaveBeenCalledWith('user')
    expect(runtimeState.getRun('s1')).toMatchObject({
      runId: slot.runId,
      status: 'terminating',
      interruptReason: 'user',
    })
  })

  it('keeps the run slot until force termination confirms process exit', async () => {
    const never = new Promise<void>(() => {})
    const terminated = deferred<void>()
    const terminate = vi.fn(() => terminated.promise)
    const slot = runtimeState.claimRun('s1', 'turn-1')!
    runtimeState.attachHandle('s1', slot.runId, handle({
      interrupt: async () => never,
      terminate,
    }))

    const stopping = runtimeState.interruptRun('s1', 'superseded', 5)
    await vi.waitFor(() => expect(terminate).toHaveBeenCalledWith('superseded'))

    expect(runtimeState.claimRun('s1', 'turn-2')).toBeUndefined()
    terminated.resolve()
    await stopping
    expect(runtimeState.getRun('s1')?.runId).toBe(slot.runId)
  })

  it('force terminates when graceful interruption rejects', async () => {
    const terminate = vi.fn(async () => {})
    const slot = runtimeState.claimRun('s1', 'turn-1')!
    runtimeState.attachHandle('s1', slot.runId, handle({
      interrupt: async () => { throw new Error('control channel closed') },
      terminate,
    }))

    await expect(runtimeState.interruptRun('s1', 'shutdown', 1_000)).resolves.toMatchObject({
      runId: slot.runId,
      forced: true,
    })
    expect(terminate).toHaveBeenCalledWith('shutdown')
  })

  it('allows force termination to be retried after a transient failure', async () => {
    const terminate = vi.fn()
      .mockRejectedValueOnce(new Error('kill failed'))
      .mockResolvedValueOnce(undefined)
    const slot = runtimeState.claimRun('s1', 'turn-1')!
    runtimeState.attachHandle('s1', slot.runId, handle({
      interrupt: async () => { throw new Error('control channel closed') },
      terminate,
    }))

    await expect(runtimeState.interruptRun('s1', 'superseded', 1_000))
      .rejects.toThrow('kill failed')
    expect(runtimeState.getRun('s1')).toMatchObject({
      runId: slot.runId,
      status: 'terminating',
      stopConfirmed: false,
    })
    expect(runtimeState.claimRun('s1', 'turn-2')).toBeUndefined()

    await expect(runtimeState.interruptRun('s1', 'superseded', 1_000)).resolves.toMatchObject({
      runId: slot.runId,
      forced: true,
    })
    expect(terminate).toHaveBeenCalledTimes(2)
  })

  it('does not allow onDone to release the slot before graceful interruption finishes', async () => {
    const interruptCalled = deferred<void>()
    const interrupted = deferred<void>()
    const slot = runtimeState.claimRun('s1', 'turn-1')!
    const stopping = runtimeState.interruptRun('s1', 'user', 1_000)
    runtimeState.attachHandle('s1', slot.runId, handle({
      interrupt: vi.fn(async () => {
        interruptCalled.resolve()
        await interrupted.promise
      }),
    }))

    await interruptCalled.promise
    expect(runtimeState.beginFinalization('s1', slot.runId)).toBeUndefined()
    expect(runtimeState.getRun('s1')?.runId).toBe(slot.runId)

    interrupted.resolve()
    await stopping
    expect(runtimeState.beginFinalization('s1', slot.runId)).toBe(slot)
    runtimeState.releaseRun('s1', slot.runId)
    expect(runtimeState.hasRun('s1')).toBe(false)
  })

  it('releases a pending question when a run is superseded', async () => {
    const slot = runtimeState.claimRun('s1', 'turn-1')!
    const pending = runtimeState.waitForQuestion({
      questionId: 'q1',
      sessionId: 's1',
      timeoutMs: 1_000,
    })
    const stopping = runtimeState.interruptRun('s1', 'superseded', 1_000)
    runtimeState.attachHandle('s1', slot.runId, handle())
    const rejected = expect(pending).rejects.toMatchObject({ code: 'ASK_USER_CANCELLED' })

    await stopping
    runtimeState.beginFinalization('s1', slot.runId)
    runtimeState.releaseRun('s1', slot.runId)
    await rejected
    expect(slot.interruptReason).toBe('superseded')
  })

  it('releases a pending question when the active run finishes directly', async () => {
    const slot = runtimeState.claimRun('s1', 'turn-1')!
    const pending = runtimeState.waitForQuestion({
      questionId: 'q1',
      sessionId: 's1',
      timeoutMs: 1_000,
    })
    const rejected = expect(pending).rejects.toMatchObject({
      code: 'ASK_USER_CANCELLED',
    })

    expect(runtimeState.beginFinalization('s1', slot.runId)).toBe(slot)
    expect(runtimeState.releaseRun('s1', slot.runId)).toBe(true)

    await rejected
    expect(runtimeState.hasQuestion('q1')).toBe(false)
    expect(runtimeState.hasRun('s1')).toBe(false)
  })
})

describe('question resolvers', () => {
  it('uses the occurrence UUID as the stale-answer token', async () => {
    const pending = runtimeState.waitForQuestion({
      questionId: 'q1',
      sessionId: 's1',
      timeoutMs: 1_000,
    })
    expect(runtimeState.hasQuestion('q2')).toBe(false)
    expect(runtimeState.hasQuestion('q1')).toBe(true)
    expect(runtimeState.resolveQuestion('q2', ['late'])).toBe(false)
    expect(runtimeState.resolveQuestion('q1', ['B'])).toBe(true)
    expect(runtimeState.resolveQuestion('q1', ['duplicate'])).toBe(false)
    await expect(pending).resolves.toEqual(['B'])
  })

  it('rejects timeout with a stable code', async () => {
    vi.useFakeTimers()
    const pending = runtimeState.waitForQuestion({
      questionId: 'q1',
      sessionId: 's1',
      timeoutMs: 100,
    })
    const rejected = expect(pending).rejects.toMatchObject({ code: 'ASK_USER_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(100)
    await rejected
  })

  it('still settles the SDK wait when timeout persistence fails', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pending = runtimeState.waitForQuestion({
      questionId: 'q1',
      sessionId: 's1',
      timeoutMs: 100,
      onTimeout: () => { throw new Error('database unavailable') },
    })
    const rejected = expect(pending).rejects.toMatchObject({ code: 'ASK_USER_TIMEOUT' })

    await vi.advanceTimersByTimeAsync(100)

    await rejected
    expect(runtimeState.hasQuestion('q1')).toBe(false)
  })
})
