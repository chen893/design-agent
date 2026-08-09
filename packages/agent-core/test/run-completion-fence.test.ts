import { describe, expect, it, vi } from 'vitest'
import {
  deliverRunResultAfterCleanup,
  forcedCleanupFence,
} from '../src/run-completion-fence.js'

describe('deliverRunResultAfterCleanup', () => {
  it('does not release a terminal result before cleanup finishes', async () => {
    let releaseCleanup!: () => void
    const cleanupBlocked = new Promise<void>((resolve) => { releaseCleanup = resolve })
    const deliver = vi.fn()
    const settled = deliverRunResultAfterCleanup({
      result: Promise.resolve({ status: 'succeeded' as const }),
      cleanup: () => cleanupBlocked,
      forceCleanup: async () => {},
      cleanupTimeoutMs: 1_000,
      deliver,
    })

    await Promise.resolve()
    expect(deliver).not.toHaveBeenCalled()

    releaseCleanup()
    await settled
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('forces cleanup after the graceful cleanup deadline before delivering', async () => {
    vi.useFakeTimers()
    try {
      const deliver = vi.fn()
      const forceCleanup = vi.fn(async () => {})
      const onCleanupFallback = vi.fn()
      const settled = deliverRunResultAfterCleanup({
        result: Promise.resolve({ status: 'failed' as const }),
        cleanup: () => new Promise<void>(() => {}),
        forceCleanup,
        cleanupTimeoutMs: 50,
        onCleanupFallback,
        deliver,
      })

      await vi.advanceTimersByTimeAsync(50)
      await settled

      expect(onCleanupFallback).toHaveBeenCalledWith(expect.objectContaining({
        message: 'Run cleanup did not finish within 50ms',
      }))
      expect(forceCleanup).toHaveBeenCalledOnce()
      expect(deliver).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the terminal result fenced when forced cleanup also fails', async () => {
    const deliver = vi.fn()

    await expect(deliverRunResultAfterCleanup({
      result: Promise.resolve({ status: 'succeeded' as const }),
      cleanup: async () => { throw new Error('graceful cleanup failed') },
      forceCleanup: async () => { throw new Error('forced cleanup failed') },
      cleanupTimeoutMs: 1_000,
      deliver,
    })).rejects.toThrow('forced cleanup failed')

    expect(deliver).not.toHaveBeenCalled()
  })

  it('separates delivery failure from the completed resource fence', async () => {
    const deliver = vi.fn(() => { throw new Error('store write failed') })
    const onDeliveryFailure = vi.fn()

    await expect(deliverRunResultAfterCleanup({
      result: Promise.resolve({ status: 'succeeded' as const }),
      cleanup: async () => {},
      forceCleanup: async () => {},
      cleanupTimeoutMs: 1_000,
      deliver,
      onDeliveryFailure,
    })).resolves.toBeUndefined()

    expect(onDeliveryFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'store write failed' }),
      { status: 'succeeded' },
    )
  })

  it('does not let a rejected completion poison a later forced cleanup', async () => {
    const settled = Promise.reject(new Error('delivery failed'))
    await expect(forcedCleanupFence(settled, Promise.resolve())).resolves.toBeUndefined()
  })
})
