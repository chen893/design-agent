/** Publish a terminal result only after every resource owner has completed cleanup. */
export async function deliverRunResultAfterCleanup<T>(input: {
  result: Promise<T>
  cleanup: () => Promise<void>
  forceCleanup: () => Promise<void>
  cleanupTimeoutMs: number
  onCleanupFallback?: (error: Error) => void
  /** Called when both graceful and forced cleanup fail. The result remains
   * undelivered so the owner can retry force cleanup before releasing a slot. */
  onCleanupFailure?: (error: Error, result: T) => void
  /**
   * Delivery is outside the resource-cleanup boundary. A persistence/observer
   * failure must be reported separately so it cannot poison later termination.
   */
  onDeliveryFailure?: (error: Error, result: T) => void
  deliver: (result: T) => void
}): Promise<void> {
  const result = await input.result
  try {
    await withTimeout(input.cleanup(), input.cleanupTimeoutMs)
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error))
    input.onCleanupFallback?.(failure)
    try {
      await input.forceCleanup()
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      input.onCleanupFailure?.(failure, result)
      throw failure
    }
  }
  try {
    input.deliver(result)
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error))
    if (!input.onDeliveryFailure) throw failure
    try {
      input.onDeliveryFailure(failure, result)
    } catch (observerError) {
      // The resource fence has already completed. Keep its result independent
      // from a secondary failure in the delivery observer.
      console.error(
        '[agent] terminal delivery failure observer failed:',
        observerError instanceof Error ? observerError.message : String(observerError),
      )
    }
  }
}

/**
 * Force termination is a resource proof, not a replay of the terminal result.
 * A previous delivery/cleanup rejection must not win over a later successful
 * process/MCP termination attempt.
 */
export function forcedCleanupFence(
  settled: Promise<void>,
  processExit: Promise<void>,
): Promise<void> {
  return Promise.race([
    settled.then(
      () => undefined,
      () => undefined,
    ),
    processExit,
  ])
}

function withTimeout(operation: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    operation,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Run cleanup did not finish within ${timeoutMs}ms`)),
        timeoutMs,
      )
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}
