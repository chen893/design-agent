import { describe, expect, it } from 'vitest'
import { AgentExecutionConfigSchema } from '../src/agent-execution-config.js'

describe('AgentExecutionConfig', () => {
  it('provides validated platform defaults', () => {
    expect(AgentExecutionConfigSchema.parse({})).toMatchObject({
      maxTurns: 40,
      apiTimeoutMs: 300_000,
      canvasScanIntervalMs: 15_000,
      maxCanvasHtmlBytes: 2 * 1024 * 1024,
      maxCanvasHtmlTotalBytes: 8 * 1024 * 1024,
      maxCanvasProjectFileBytes: 16 * 1024 * 1024,
      maxCanvasProjectTotalBytes: 64 * 1024 * 1024,
      maxCanvasProjectFiles: 2_000,
      softStallTimeoutMs: 120_000,
      statusEventIntervalMs: 10_000,
      watchdogTimeoutMs: 900_000,
      watchdogPollIntervalMs: 60_000,
      terminationTimeoutMs: 15_000,
      toolFailureGuard: {
        mode: 'enforce',
        guideAt: 2,
        denyAt: 2,
        stopAt: 5,
        maxTrackedOperations: 128,
      },
    })
  })

  it('rejects inconsistent watchdog and failure thresholds', () => {
    expect(() => AgentExecutionConfigSchema.parse({
      watchdogTimeoutMs: 1_000,
      watchdogPollIntervalMs: 2_000,
    })).toThrow(/watchdogPollIntervalMs/)
    expect(() => AgentExecutionConfigSchema.parse({
      softStallTimeoutMs: 2_000,
      watchdogTimeoutMs: 1_000,
    })).toThrow(/softStallTimeoutMs/)
    expect(() => AgentExecutionConfigSchema.parse({
      statusEventIntervalMs: 2_000,
      softStallTimeoutMs: 1_000,
    })).toThrow(/statusEventIntervalMs/)
    expect(() => AgentExecutionConfigSchema.parse({
      maxCanvasHtmlBytes: 2_000,
      maxCanvasHtmlTotalBytes: 1_000,
    })).toThrow(/maxCanvasHtmlTotalBytes/)
    expect(() => AgentExecutionConfigSchema.parse({
      maxCanvasProjectFileBytes: 2_000,
      maxCanvasProjectTotalBytes: 1_000,
    })).toThrow(/maxCanvasProjectTotalBytes/)
    expect(() => AgentExecutionConfigSchema.parse({
      toolFailureGuard: { guideAt: 3, denyAt: 2, stopAt: 5 },
    })).toThrow(/guideAt/)
    expect(() => AgentExecutionConfigSchema.parse({
      toolFailureGuard: { guideAt: 2, denyAt: 5, stopAt: 5 },
    })).toThrow(/denyAt/)
  })
})
