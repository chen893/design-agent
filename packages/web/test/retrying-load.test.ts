import { afterEach, describe, expect, it, vi } from 'vitest'
import { startRetriableLoad } from '../src/shared/lib/retry'
import { ApiError } from '../src/shared/api/client.js'
import { isTransientInitialLoadFailure } from '../src/app/initial-load-retry.js'

describe('startRetriableLoad', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('recovers from transient failures and reports the outage only once', async () => {
    vi.useFakeTimers()
    const operation = vi.fn()
      .mockRejectedValueOnce(new Error('restart-1'))
      .mockRejectedValueOnce(new Error('restart-2'))
      .mockResolvedValue('ready')
    const onSuccess = vi.fn()
    const onFirstFailure = vi.fn()

    const cancel = startRetriableLoad({
      operation,
      onSuccess,
      onFirstFailure,
      shouldRetry: () => true,
    })
    await vi.advanceTimersByTimeAsync(3_000)

    expect(operation).toHaveBeenCalledTimes(3)
    expect(onFirstFailure).toHaveBeenCalledTimes(1)
    expect(onSuccess).toHaveBeenCalledWith('ready')
    cancel()
  })

  it('does not retry permanent failures or publish after cancellation', async () => {
    vi.useFakeTimers()
    const permanentOperation = vi.fn().mockRejectedValue(new Error('invalid'))
    startRetriableLoad({
      operation: permanentOperation,
      onSuccess: vi.fn(),
      onFirstFailure: vi.fn(),
      shouldRetry: () => false,
    })
    await vi.runAllTimersAsync()
    expect(permanentOperation).toHaveBeenCalledTimes(1)

    let resolveOperation!: (value: string) => void
    const onSuccess = vi.fn()
    const cancel = startRetriableLoad({
      operation: () => new Promise<string>((resolve) => { resolveOperation = resolve }),
      onSuccess,
      onFirstFailure: vi.fn(),
      shouldRetry: () => true,
    })
    cancel()
    resolveOperation('late')
    await Promise.resolve()
    expect(onSuccess).not.toHaveBeenCalled()
  })
})

describe('initial load retry policy', () => {
  it('retries outages but not permanent client failures', () => {
    expect(isTransientInitialLoadFailure(new Error('offline'))).toBe(true)
    expect(isTransientInitialLoadFailure(new ApiError(503, 'unavailable'))).toBe(true)
    expect(isTransientInitialLoadFailure(new ApiError(404, 'missing'))).toBe(false)
  })
})
