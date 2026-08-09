import { context, trace } from '@opentelemetry/api'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base'
import { describe, expect, it } from 'vitest'
import { TurnTelemetry, type TurnTelemetryDiagnostic } from '../src/turn-telemetry.js'

class ToggleExporter implements SpanExporter {
  readonly spans: ReadableSpan[] = []
  fail = false

  export(spans: ReadableSpan[], callback: Parameters<SpanExporter['export']>[1]): void {
    this.spans.push(...spans)
    callback(this.fail
      ? { code: 1, error: new Error('collector unavailable') }
      : { code: 0 })
  }

  shutdown(): Promise<void> {
    return Promise.resolve()
  }
}

describe('TurnTelemetry', () => {
  it('creates root spans, preserves active context, and isolates export failures', async () => {
    const exporter = new ToggleExporter()
    const diagnostics: TurnTelemetryDiagnostic[] = []
    const telemetry = new TurnTelemetry({
      enabled: true,
      collectorEndpoint: 'http://127.0.0.1:4318',
      serviceName: 'design-agent-server-test',
      serviceVersion: 'test',
      deploymentEnvironment: 'test',
      traceSampleRatio: 1,
      scheduledDelayMs: 60_000,
      exportTimeoutMs: 1_000,
      maxQueueSize: 32,
      maxExportBatchSize: 16,
    }, { exporter })
    telemetry.setDiagnosticSink((entry) => diagnostics.push(entry))

    try {
      const first = telemetry.startTurn({
        turnId: 'turn-success',
        sessionId: 'session-1',
        taskKind: 'design',
        recoveryMode: 'none',
        skillId: 'od-craft',
      })
      expect(first).toBeDefined()
      first!.run(() => {
        expect(trace.getSpan(context.active())?.spanContext().traceId).toBe(first!.traceId)
      })
      telemetry.recordRunStatus('turn-success', {
        phase: 'retrying',
        health: 'degraded',
        lastTransportAt: 200,
        lastProgressAt: 100,
        retry: {
          attempt: 2,
          maxRetries: 10,
          retryAt: 500,
          reason: 'connection',
        },
      })
      telemetry.finishTurn('turn-success', {
        state: 'succeeded',
        resultReason: 'success',
        providerSessionId: 'provider-1',
      })
      await telemetry.forceFlush()

      const success = exporter.spans.find((span) => (
        span.attributes['design.turn_id'] === 'turn-success'
      ))
      expect(success?.parentSpanContext).toBeUndefined()
      expect(success?.attributes).toMatchObject({
        'design.session_id': 'session-1',
        'design.retry.attempt': 2,
        'design.turn.state': 'succeeded',
        'provider.session_id': 'provider-1',
        'langfuse.session.id': 'session-1',
      })

      exporter.fail = true
      const failedExport = telemetry.startTurn({
        turnId: 'turn-export-failure',
        sessionId: 'session-1',
        taskKind: 'design',
        recoveryMode: 'none',
      })
      telemetry.finishTurn('turn-export-failure', {
        state: 'succeeded',
        resultReason: 'success',
      })
      const exportFailure = await telemetry.forceFlush().then(
        () => undefined,
        (error: unknown) => error,
      )
      expect(exportFailure).toBeDefined()
      expect(diagnostics).toEqual([expect.objectContaining({
        turnId: 'turn-export-failure',
        traceId: failedExport?.traceId,
        diagnostic: expect.objectContaining({
          source: 'telemetry',
          kind: 'export_error',
          severity: 'warning',
        }),
      })])
    } finally {
      await telemetry.shutdown()
    }
  })
})
