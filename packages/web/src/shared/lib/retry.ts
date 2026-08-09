export const DEFAULT_RETRY_BACKOFF = {
  baseMs: 1_000,
  maxMs: 10_000,
} as const

export function boundedExponentialDelay(
  attempt: number,
  backoff: { baseMs: number; maxMs: number } = DEFAULT_RETRY_BACKOFF,
): number {
  const boundedAttempt = Math.max(0, Math.min(attempt, 30))
  return Math.min(backoff.baseMs * (2 ** boundedAttempt), backoff.maxMs)
}

export function startRetriableLoad<T>(input: {
  operation: () => Promise<T>
  onSuccess: (value: T) => void
  onFirstFailure: (error: unknown) => void
  shouldRetry: (error: unknown) => boolean
  retryDelay?: (attempt: number) => number
}): () => void {
  let cancelled = false
  let attempt = 0
  let failureReported = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const retryDelay = input.retryDelay ?? boundedExponentialDelay

  const run = () => {
    let operation: Promise<T>
    try {
      operation = input.operation()
    } catch (error) {
      operation = Promise.reject(error)
    }
    void operation.then(
        (value) => {
          if (!cancelled) input.onSuccess(value)
        },
        (error: unknown) => {
          if (cancelled) return
          if (!failureReported) {
            failureReported = true
            input.onFirstFailure(error)
          }
          if (!input.shouldRetry(error)) return
          const delay = retryDelay(attempt)
          attempt += 1
          retryTimer = setTimeout(() => {
            retryTimer = undefined
            if (!cancelled) run()
          }, delay)
        },
      )
  }

  run()
  return () => {
    cancelled = true
    if (retryTimer) clearTimeout(retryTimer)
  }
}
