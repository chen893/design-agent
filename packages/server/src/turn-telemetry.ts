import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  context,
  trace,
  type Context,
  type Span,
} from '@opentelemetry/api'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  type ReadableSpan,
  type SpanExporter,
} from '@opentelemetry/sdk-trace-base'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import type { RunDiagnosticData, RunStatusData } from '@design-agent/shared'
import type { RuntimeConfig } from './runtime-config.js'

type ObservabilityConfig = RuntimeConfig['observability']

export interface TurnTraceStart {
  turnId: string
  sessionId: string
  taskKind: 'design' | 'skill_authoring'
  recoveryMode: string
  skillId?: string
}

export interface TurnTraceContext {
  traceId: string
  spanId: string
  run<T>(operation: () => T): T
}

export interface TurnTraceResult {
  state: 'succeeded' | 'cancelled' | 'failed' | 'interrupted'
  resultReason: string
  providerSessionId?: string
  failureKind?: string
}

export interface TurnTelemetryDiagnostic {
  turnId: string
  traceId: string
  spanId: string
  diagnostic: RunDiagnosticData
}

interface ActiveTurnTrace {
  span: Span
  context: Context
  traceId: string
  spanId: string
}

interface TurnTelemetryOptions {
  exporter?: SpanExporter
  registerGlobal?: boolean
}

export class TurnTelemetry {
  private readonly active = new Map<string, ActiveTurnTrace>()
  private readonly provider?: NodeTracerProvider
  private readonly tracer?: ReturnType<NodeTracerProvider['getTracer']>
  private diagnosticSink?: (entry: TurnTelemetryDiagnostic) => void
  private stopped = false

  constructor(
    readonly config: ObservabilityConfig,
    options: TurnTelemetryOptions = {},
  ) {
    if (!config.enabled) return

    const exporter = options.exporter ?? new OTLPTraceExporter({
      url: traceExportUrl(config.collectorEndpoint),
      timeoutMillis: config.exportTimeoutMs,
    })
    const reportingExporter = new ReportingSpanExporter(
      exporter,
      (spans, error) => this.reportExportFailure(spans, error),
    )
    this.provider = new NodeTracerProvider({
      resource: resourceFromAttributes({
        'service.name': config.serviceName,
        'service.version': config.serviceVersion,
        'deployment.environment.name': config.deploymentEnvironment,
      }),
      sampler: new ParentBasedSampler({
        root: new TraceIdRatioBasedSampler(config.traceSampleRatio),
      }),
      spanProcessors: [new BatchSpanProcessor(reportingExporter, {
        scheduledDelayMillis: config.scheduledDelayMs,
        exportTimeoutMillis: config.exportTimeoutMs,
        maxQueueSize: config.maxQueueSize,
        maxExportBatchSize: config.maxExportBatchSize,
      })],
    })
    if (options.registerGlobal !== false) this.provider.register()
    this.tracer = this.provider.getTracer('design-agent-runtime', config.serviceVersion)
  }

  get enabled(): boolean {
    return Boolean(this.provider && this.tracer)
  }

  setDiagnosticSink(sink: (entry: TurnTelemetryDiagnostic) => void): void {
    this.diagnosticSink = sink
  }

  startTurn(input: TurnTraceStart): TurnTraceContext | undefined {
    if (!this.tracer || this.stopped) return undefined
    if (this.active.has(input.turnId)) {
      throw new Error(`Turn trace already exists: ${input.turnId}`)
    }
    const span = this.tracer.startSpan('execute-design-turn', {
      root: true,
      kind: SpanKind.INTERNAL,
      attributes: {
        'design.turn_id': input.turnId,
        'design.session_id': input.sessionId,
        'design.task_kind': input.taskKind,
        'design.recovery_mode': input.recoveryMode,
        ...(input.skillId ? { 'design.skill_id': input.skillId } : {}),
        'langfuse.trace.name': 'execute-design-turn',
        'langfuse.session.id': input.sessionId,
        'langfuse.trace.metadata.design_turn_id': input.turnId,
        'langfuse.trace.metadata.design_task_kind': input.taskKind,
        'langfuse.trace.tags': ['design-agent', this.config.deploymentEnvironment],
      },
    }, ROOT_CONTEXT)
    const spanContext = span.spanContext()
    const active = {
      span,
      context: trace.setSpan(ROOT_CONTEXT, span),
      traceId: spanContext.traceId,
      spanId: spanContext.spanId,
    }
    this.active.set(input.turnId, active)
    return {
      traceId: active.traceId,
      spanId: active.spanId,
      run: <T>(operation: () => T) => context.with(active.context, operation),
    }
  }

  setProviderSessionId(turnId: string, providerSessionId: string): void {
    this.active.get(turnId)?.span.setAttribute('provider.session_id', providerSessionId)
  }

  recordRunStatus(turnId: string, status: RunStatusData): void {
    const active = this.active.get(turnId)
    if (!active) return
    active.span.setAttributes({
      'design.run.phase': status.phase,
      'design.run.health': status.health,
      ...(status.retry
        ? {
            'design.retry.attempt': status.retry.attempt,
            'design.retry.max': status.retry.maxRetries,
            'design.retry.reason': status.retry.reason,
          }
        : {}),
    })
    active.span.addEvent('design.run.status', {
      'design.run.phase': status.phase,
      'design.run.health': status.health,
      ...(status.retry ? { 'design.retry.attempt': status.retry.attempt } : {}),
    })
  }

  finishTurn(turnId: string, result: TurnTraceResult): void {
    const active = this.active.get(turnId)
    if (!active) return
    active.span.setAttributes({
      'design.turn.state': result.state,
      'design.result.reason': result.resultReason,
      ...(result.providerSessionId ? { 'provider.session_id': result.providerSessionId } : {}),
      ...(result.failureKind ? { 'error.type': result.failureKind } : {}),
    })
    active.span.setStatus(result.state === 'failed'
      ? { code: SpanStatusCode.ERROR, message: result.failureKind ?? result.resultReason }
      : { code: SpanStatusCode.OK })
    active.span.end()
    this.active.delete(turnId)
  }

  async forceFlush(): Promise<void> {
    await this.provider?.forceFlush()
  }

  async shutdown(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    for (const [turnId, active] of this.active) {
      active.span.setAttributes({
        'design.turn.state': 'interrupted',
        'design.result.reason': 'shutdown',
      })
      active.span.setStatus({ code: SpanStatusCode.ERROR, message: 'shutdown' })
      active.span.end()
      this.active.delete(turnId)
    }
    await this.provider?.shutdown()
  }

  private reportExportFailure(spans: ReadableSpan[], error: Error): void {
    const roots = new Map<string, ReadableSpan>()
    for (const span of spans) {
      const turnId = span.attributes['design.turn_id']
      if (typeof turnId === 'string') roots.set(turnId, span)
    }
    console.warn(`[telemetry] trace export failed for ${roots.size} turn(s): ${error.message}`)
    const occurredAt = Date.now()
    for (const [turnId, span] of roots) {
      const spanContext = span.spanContext()
      this.diagnosticSink?.({
        turnId,
        traceId: spanContext.traceId,
        spanId: spanContext.spanId,
        diagnostic: {
          source: 'telemetry',
          kind: 'export_error',
          severity: 'warning',
          occurredAt,
          message: error.message.slice(0, 16_000) || 'OpenTelemetry trace export failed',
        },
      })
    }
  }
}

class ReportingSpanExporter implements SpanExporter {
  constructor(
    private readonly inner: SpanExporter,
    private readonly onFailure: (spans: ReadableSpan[], error: Error) => void,
  ) {}

  export(spans: ReadableSpan[], callback: Parameters<SpanExporter['export']>[1]): void {
    try {
      this.inner.export(spans, (result) => {
        if (result.code !== 0) {
          this.onFailure(spans, result.error ?? new Error('OpenTelemetry trace export failed'))
        }
        callback(result)
      })
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      this.onFailure(spans, failure)
      callback({ code: 1, error: failure })
    }
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve()
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown()
  }
}

function traceExportUrl(endpoint: string): string {
  const normalized = endpoint.replace(/\/+$/, '')
  return normalized.endsWith('/v1/traces') ? normalized : `${normalized}/v1/traces`
}
