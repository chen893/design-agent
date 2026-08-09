import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type {
  RunDiagnosticData,
  RunPhase,
  RunRetryReason,
  RunStatusData,
} from '@design-agent/shared'

interface SdkRunProgressTrackerOptions {
  now?: () => number
  softStallTimeoutMs: number
  hardStallTimeoutMs: number
  statusEventIntervalMs: number
  emit: (status: RunStatusData) => void
  emitDiagnostic?: (diagnostic: RunDiagnosticData) => void
}

export class SdkRunProgressTracker {
  lastTransportAt = 0
  lastProgressAt = 0

  private phase: RunPhase = 'connecting'
  private health: RunStatusData['health'] = 'healthy'
  private retry: RunStatusData['retry']
  private lastEmittedAt = 0
  private waiting = false
  private hardStallReported = false

  constructor(private readonly options: SdkRunProgressTrackerOptions) {}

  start(): void {
    const now = this.now()
    this.lastTransportAt = now
    this.lastProgressAt = now
    this.publish(true)
  }

  observe(message: SDKMessage): void {
    const now = this.now()
    this.lastTransportAt = now
    const record = message as unknown as Record<string, unknown>

    if (record.type === 'system' && record.subtype === 'api_retry') {
      const status = typeof record.error_status === 'number' ? record.error_status : undefined
      const attempt = positiveInteger(record.attempt, 1)
      const maxRetries = positiveInteger(record.max_retries, attempt)
      const retryDelayMs = nonnegativeInteger(record.retry_delay_ms, 0)
      const reason = classifyRetryReason(record.error, status)
      this.phase = 'retrying'
      this.health = 'degraded'
      this.retry = {
        attempt,
        maxRetries,
        retryAt: now + retryDelayMs,
        reason,
        ...(status === undefined ? {} : { status }),
      }
      this.options.emitDiagnostic?.({
        source: 'sdk',
        kind: 'api_retry',
        severity: 'warning',
        occurredAt: now,
        message: `API retry ${attempt}/${maxRetries}: ${reason}`,
        attempt,
        maxRetries,
        ...(status === undefined ? {} : { status }),
      })
      this.publish(true)
      return
    }

    if (record.type === 'system' && record.subtype === 'status') {
      this.phase = record.status === 'requesting' ? 'requesting' : this.phase
      this.health = 'healthy'
      this.retry = undefined
      this.publish(this.phase === 'requesting')
      return
    }

    if (record.type === 'system' && record.subtype === 'thinking_tokens') {
      this.markProgress('thinking', now)
      return
    }

    if (record.type === 'stream_event') {
      const event = record.event as Record<string, unknown> | undefined
      const delta = event?.delta as Record<string, unknown> | undefined
      const block = event?.content_block as Record<string, unknown> | undefined
      const deltaType = delta?.type
      const blockType = block?.type
      if (deltaType === 'thinking_delta' || blockType === 'thinking' || blockType === 'reasoning') {
        this.markProgress('thinking', now)
      } else if (deltaType === 'text_delta' || blockType === 'text') {
        this.markProgress('generating', now)
      } else if (deltaType === 'input_json_delta' || blockType === 'tool_use') {
        this.markProgress('tool_running', now)
      }
      return
    }

    if (record.type === 'tool_progress' || record.type === 'user') {
      this.markProgress('tool_running', now)
      return
    }

    if (record.type === 'assistant') {
      this.markProgress('generating', now)
      return
    }

    if (record.type === 'result') this.markProgress('generating', now)
  }

  poll(waitingForUser: boolean): { hardStalled: boolean } {
    const now = this.now()
    if (waitingForUser) {
      this.waiting = true
      this.phase = 'waiting_for_user'
      this.health = 'healthy'
      this.retry = undefined
      this.publish(true)
      return { hardStalled: false }
    }
    if (this.waiting) {
      this.waiting = false
      this.lastTransportAt = now
      this.lastProgressAt = now
      this.phase = 'requesting'
      this.health = 'healthy'
      this.retry = undefined
      this.publish(true)
      return { hardStalled: false }
    }

    const idleMs = now - this.lastProgressAt
    const hardStalled = idleMs > this.options.hardStallTimeoutMs
    if (hardStalled) {
      this.phase = 'stalled'
      this.health = 'stalled'
      this.retry = undefined
      if (!this.hardStallReported) {
        this.hardStallReported = true
        this.options.emitDiagnostic?.({
          source: 'watchdog',
          kind: 'hard_stall',
          severity: 'error',
          occurredAt: now,
          message: `No model progress for ${idleMs}ms`,
        })
      }
      this.publish(true)
      return { hardStalled: true }
    }
    if (idleMs > this.options.softStallTimeoutMs) {
      const newlyStalled = this.phase !== 'stalled'
      this.phase = 'stalled'
      this.health = 'stalled'
      this.retry = undefined
      if (newlyStalled) {
        this.options.emitDiagnostic?.({
          source: 'watchdog',
          kind: 'soft_stall',
          severity: 'warning',
          occurredAt: now,
          message: `No model progress for ${idleMs}ms`,
        })
      }
      this.publish(newlyStalled)
    } else {
      this.publish(false)
    }
    return { hardStalled: false }
  }

  private markProgress(phase: RunPhase, now: number): void {
    const changed = this.phase !== phase || this.health !== 'healthy' || this.retry !== undefined
    this.lastProgressAt = now
    this.phase = phase
    this.health = 'healthy'
    this.retry = undefined
    this.hardStallReported = false
    this.publish(changed)
  }

  private publish(force: boolean): void {
    const now = this.now()
    if (!force && now - this.lastEmittedAt < this.options.statusEventIntervalMs) return
    this.lastEmittedAt = now
    this.options.emit({
      phase: this.phase,
      health: this.health,
      lastTransportAt: this.lastTransportAt,
      lastProgressAt: this.lastProgressAt,
      ...(this.retry ? { retry: this.retry } : {}),
    })
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

function nonnegativeInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback
}

function classifyRetryReason(error: unknown, status?: number): RunRetryReason {
  if (status === undefined) return 'connection'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 429 || error === 'rate_limit') return 'rate_limit'
  if (error === 'overloaded') return 'overloaded'
  if (status >= 500) return 'server_error'
  return 'unknown'
}
