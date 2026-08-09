import { describe, expect, it } from 'vitest'
import { parseRuntimeConfig } from '../src/runtime-config'

describe('runtime config', () => {
  it('loads a coherent default configuration', () => {
    const config = parseRuntimeConfig({})

    expect(config.port).toBe(5181)
    expect(config.maxQueuedIntentBytes).toBeLessThanOrEqual(config.httpJsonBodyLimitBytes)
    expect(config.maxQueuedIntentBytes).toBeLessThanOrEqual(config.maxQueuedBytesPerSession)
    expect(config.maxRestartContextBytes).toBeGreaterThan(config.maxQueuedIntentBytes * 2)
    expect(config.maxRestartContextTurns).toBe(32)
    expect(config.observability).toMatchObject({
      enabled: false,
      collectorEndpoint: 'http://127.0.0.1:4318',
      traceSampleRatio: 1,
    })
  })

  it('rejects ports outside the TCP range', () => {
    expect(() => parseRuntimeConfig({ PORT: '65536' })).toThrow()
  })

  it('rejects queue limits that cannot admit one valid intent', () => {
    expect(() => parseRuntimeConfig({
      DESIGN_AGENT_MAX_QUEUED_INTENT_BYTES: '2048',
      DESIGN_AGENT_MAX_QUEUED_BYTES_PER_SESSION: '1024',
    })).toThrow(/maxQueuedBytesPerSession/)
  })

  it('rejects an HTTP body limit below the intent limit', () => {
    expect(() => parseRuntimeConfig({
      DESIGN_AGENT_HTTP_JSON_BODY_LIMIT_BYTES: '1024',
      DESIGN_AGENT_MAX_QUEUED_INTENT_BYTES: '2048',
      DESIGN_AGENT_MAX_QUEUED_BYTES_PER_SESSION: '4096',
    })).toThrow(/httpJsonBodyLimitBytes/)
  })

  it('maps restart context and Agent event budgets from the environment', () => {
    const config = parseRuntimeConfig({
      DESIGN_AGENT_MAX_AGENT_EVENT_BYTES_PER_TURN: '4096',
      DESIGN_AGENT_MAX_RESTART_CONTEXT_BYTES: '600000',
      DESIGN_AGENT_MAX_RESTART_CONTEXT_TURNS: '12',
    })

    expect(config.maxAgentEventBytesPerTurn).toBe(4096)
    expect(config.maxRestartContextBytes).toBe(600000)
    expect(config.maxRestartContextTurns).toBe(12)
  })

  it('rejects a restart budget that cannot retain a maximum prompt and direction', () => {
    expect(() => parseRuntimeConfig({
      DESIGN_AGENT_MAX_QUEUED_INTENT_BYTES: '1000',
      DESIGN_AGENT_MAX_RESTART_CONTEXT_BYTES: '6000',
    })).toThrow(/prompt and the latest direction/)
  })

  it('bounds the configured restart context turn window', () => {
    expect(() => parseRuntimeConfig({
      DESIGN_AGENT_MAX_RESTART_CONTEXT_TURNS: '2',
    })).toThrow()
    expect(() => parseRuntimeConfig({
      DESIGN_AGENT_MAX_RESTART_CONTEXT_TURNS: '257',
    })).toThrow()
  })

  it('maps Agent execution resource limits from the environment', () => {
    const config = parseRuntimeConfig({
      DESIGN_AGENT_MAX_CANVAS_HTML_BYTES: '4096',
      DESIGN_AGENT_MAX_CANVAS_HTML_TOTAL_BYTES: '16384',
      DESIGN_AGENT_MAX_CANVAS_PROJECT_FILE_BYTES: '32768',
      DESIGN_AGENT_MAX_CANVAS_PROJECT_TOTAL_BYTES: '131072',
      DESIGN_AGENT_MAX_CANVAS_PROJECT_FILES: '300',
      DESIGN_AGENT_SOFT_STALL_TIMEOUT_MS: '1200',
      DESIGN_AGENT_RUN_STATUS_EVENT_INTERVAL_MS: '300',
      DESIGN_AGENT_WATCHDOG_TIMEOUT_MS: '2500',
      DESIGN_AGENT_TERMINATION_TIMEOUT_MS: '2500',
    })

    expect(config.agentExecution).toMatchObject({
      maxCanvasHtmlBytes: 4096,
      maxCanvasHtmlTotalBytes: 16384,
      maxCanvasProjectFileBytes: 32768,
      maxCanvasProjectTotalBytes: 131072,
      maxCanvasProjectFiles: 300,
      softStallTimeoutMs: 1200,
      statusEventIntervalMs: 300,
      watchdogTimeoutMs: 2500,
      terminationTimeoutMs: 2500,
    })
  })

  it('rejects a total Canvas read budget below the per-file budget', () => {
    expect(() => parseRuntimeConfig({
      DESIGN_AGENT_MAX_CANVAS_HTML_BYTES: '4096',
      DESIGN_AGENT_MAX_CANVAS_HTML_TOTAL_BYTES: '2048',
    })).toThrow(/maxCanvasHtmlTotalBytes/)
  })

  it('maps and validates observability settings', () => {
    const config = parseRuntimeConfig({
      DESIGN_AGENT_OBSERVABILITY_ENABLED: 'true',
      DESIGN_AGENT_OTEL_COLLECTOR_ENDPOINT: 'http://collector:4318',
      DESIGN_AGENT_OTEL_TRACE_SAMPLE_RATIO: '0.25',
      DESIGN_AGENT_OTEL_MAX_QUEUE_SIZE: '100',
      DESIGN_AGENT_OTEL_MAX_EXPORT_BATCH_SIZE: '50',
    })

    expect(config.observability).toMatchObject({
      enabled: true,
      collectorEndpoint: 'http://collector:4318',
      traceSampleRatio: 0.25,
      maxQueueSize: 100,
      maxExportBatchSize: 50,
    })
    expect(() => parseRuntimeConfig({
      DESIGN_AGENT_OTEL_MAX_QUEUE_SIZE: '10',
      DESIGN_AGENT_OTEL_MAX_EXPORT_BATCH_SIZE: '20',
    })).toThrow(/maxExportBatchSize/)
  })
})
