import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  answerPendingQuestion,
  attachRunHandle,
  awaitInterruptRunningAgent,
  beginRunFinalization,
  claimRunSlot,
  createPendingQuestion,
  releaseRunSlot,
  runningAgents,
} from '../src/agent-state'
import type { AgentRunHandle } from '@design-agent/agent-core'
import { classifyAgentFailure } from '../src/session-lifecycle'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function handle(overrides: Partial<AgentRunHandle> = {}): AgentRunHandle {
  return {
    abort: vi.fn(),
    interrupt: vi.fn(async () => {}),
    status: 'running',
    settled: Promise.resolve(),
    ...overrides,
  }
}

afterEach(() => {
  runningAgents.clear()
  vi.useRealTimers()
})

describe('run slots', () => {
  it('claims synchronously and rejects a duplicate start', () => {
    const first = claimRunSlot('s1')
    expect(first).toBeTruthy()
    expect(first?.status).toBe('starting')
    expect(claimRunSlot('s1')).toBeNull()
  })

  it('does not let an old run finalizer release a successor', () => {
    const first = claimRunSlot('s1')!
    expect(beginRunFinalization('s1', first.runId)).toBe(true)
    expect(releaseRunSlot('s1', first.runId)).toBe(true)

    const second = claimRunSlot('s1')!
    expect(releaseRunSlot('s1', first.runId)).toBe(false)
    expect(runningAgents.get('s1')?.runId).toBe(second.runId)
  })

  it('keeps a stopping slot after interrupt timeout', async () => {
    const never = new Promise<void>(() => {})
    const slot = claimRunSlot('s1')!
    attachRunHandle('s1', slot.runId, handle({ interrupt: async () => never }))

    await expect(awaitInterruptRunningAgent('s1', 'user', 5)).rejects.toThrow(/timeout/)
    expect(runningAgents.get('s1')).toMatchObject({ runId: slot.runId, status: 'stopping' })
  })

  it('waits for a starting handle and finalizer before stop resolves', async () => {
    const interruptCalled = deferred<void>()
    const slot = claimRunSlot('s1')!
    const stopping = awaitInterruptRunningAgent('s1', 'user', 1_000)
    const sdkHandle = handle({
      interrupt: vi.fn(async () => { interruptCalled.resolve() }),
    })

    attachRunHandle('s1', slot.runId, sdkHandle)
    await interruptCalled.promise
    let stopped = false
    void stopping.then(() => { stopped = true })
    await Promise.resolve()
    expect(stopped).toBe(false)

    beginRunFinalization('s1', slot.runId)
    releaseRunSlot('s1', slot.runId)
    await stopping
    expect(stopped).toBe(true)
  })

  it('marks a steer interruption as superseded without treating it as a user stop', async () => {
    const slot = claimRunSlot('s1')!
    const sdkHandle = handle()
    attachRunHandle('s1', slot.runId, sdkHandle)

    const interrupting = awaitInterruptRunningAgent('s1', 'superseded', 1_000)
    await vi.waitFor(() => expect(sdkHandle.interrupt).toHaveBeenCalledWith('superseded'))

    expect(runningAgents.get('s1')).toMatchObject({
      runId: slot.runId,
      status: 'stopping',
      superseded: true,
    })
    expect(runningAgents.get('s1')?.stopped).toBeUndefined()

    beginRunFinalization('s1', slot.runId)
    releaseRunSlot('s1', slot.runId)
    await interrupting
  })
})

describe('pending questions', () => {
  it('cancels a superseded question and answers the active one once', async () => {
    const first = createPendingQuestion('s1', 1_000)
    const second = createPendingQuestion('s1', 1_000)

    await expect(first).rejects.toMatchObject({ code: 'ASK_USER_CANCELLED' })
    expect(answerPendingQuestion('s1', ['B'])).toBe(true)
    expect(answerPendingQuestion('s1', ['late'])).toBe(false)
    await expect(second).resolves.toEqual(['B'])
  })

  it('rejects timeout with a stable code', async () => {
    vi.useFakeTimers()
    const closed: string[] = []
    const pending = createPendingQuestion('s1', 100, (reason) => closed.push(reason))
    const rejected = expect(pending).rejects.toMatchObject({ code: 'ASK_USER_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(100)
    await rejected
    expect(closed).toEqual(['timeout'])
  })

  it('reports answered and cancelled question closures without treating either as failure', async () => {
    const answered: string[] = []
    const first = createPendingQuestion('s1', 1_000, (reason) => answered.push(reason))
    expect(answerPendingQuestion('s1', ['B'])).toBe(true)
    await expect(first).resolves.toEqual(['B'])
    expect(answered).toEqual(['answered'])

    const cancelled: string[] = []
    const second = createPendingQuestion('s1', 1_000, (reason) => cancelled.push(reason))
    expect(answerPendingQuestion('s1', [''])).toBe(true)
    await expect(second).resolves.toEqual([''])
    expect(cancelled).toEqual(['cancelled'])
  })
})

describe('agent failure classification', () => {
  it('does not treat provider AbortError text as a user stop without explicit intent', () => {
    expect(classifyAgentFailure(new Error('AbortError: signal is aborted without reason')))
      .toBe('agent_error')
    expect(classifyAgentFailure(new Error('AbortError'), { interruptReason: 'user' }))
      .toBe('user_stop')
  })
})
