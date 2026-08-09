import { describe, expect, it } from 'vitest'
import type { RunStatusData } from '@design-agent/shared'
import { SdkRunProgressTracker } from '../src/sdk-run-progress.js'

function createTracker() {
  let now = 1_000
  const statuses: RunStatusData[] = []
  const tracker = new SdkRunProgressTracker({
    now: () => now,
    softStallTimeoutMs: 100,
    hardStallTimeoutMs: 300,
    statusEventIntervalMs: 10,
    emit: (status) => statuses.push(status),
  })
  tracker.start()
  return {
    tracker,
    statuses,
    setNow(value: number) { now = value },
  }
}

describe('SDK run progress tracking', () => {
  it('reports API retries without treating them as model progress', () => {
    const { tracker, statuses, setNow } = createTracker()

    setNow(1_100)
    tracker.observe({
      type: 'system',
      subtype: 'api_retry',
      attempt: 2,
      max_retries: 10,
      retry_delay_ms: 5_000,
      error_status: null,
      error: 'unknown',
      uuid: 'retry-1',
      session_id: 'provider-1',
    } as any)

    expect(tracker.lastTransportAt).toBe(1_100)
    expect(tracker.lastProgressAt).toBe(1_000)
    expect(statuses.at(-1)).toMatchObject({
      phase: 'retrying',
      health: 'degraded',
      retry: {
        attempt: 2,
        maxRetries: 10,
        retryAt: 6_100,
        reason: 'connection',
      },
    })

    setNow(1_301)
    expect(tracker.poll(false).hardStalled).toBe(true)
  })

  it('soft-stalls despite transport-only system activity and recovers on thinking progress', () => {
    const { tracker, statuses, setNow } = createTracker()

    setNow(1_050)
    tracker.observe({
      type: 'system',
      subtype: 'status',
      status: 'requesting',
      uuid: 'status-1',
      session_id: 'provider-1',
    } as any)
    setNow(1_101)
    expect(tracker.poll(false).hardStalled).toBe(false)
    expect(statuses.at(-1)).toMatchObject({ phase: 'stalled', health: 'stalled' })
    expect(tracker.lastProgressAt).toBe(1_000)

    setNow(1_120)
    tracker.observe({
      type: 'system',
      subtype: 'thinking_tokens',
      estimated_tokens: 12,
      estimated_tokens_delta: 3,
      uuid: 'thinking-1',
      session_id: 'provider-1',
    } as any)
    expect(tracker.lastProgressAt).toBe(1_120)
    expect(statuses.at(-1)).toMatchObject({ phase: 'thinking', health: 'healthy' })
  })

  it('pauses stall accounting while waiting for user input', () => {
    const { tracker, statuses, setNow } = createTracker()

    setNow(1_250)
    expect(tracker.poll(true).hardStalled).toBe(false)
    expect(statuses.at(-1)).toMatchObject({ phase: 'waiting_for_user', health: 'healthy' })

    setNow(5_000)
    expect(tracker.poll(true).hardStalled).toBe(false)
    setNow(5_010)
    expect(tracker.poll(false).hardStalled).toBe(false)
    expect(tracker.lastProgressAt).toBe(5_010)
  })
})
