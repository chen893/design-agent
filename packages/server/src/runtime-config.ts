import { z } from 'zod'
import { AgentExecutionConfigSchema, loadRepoDotEnv } from '@design-agent/agent-core'
import { RESTART_CONTEXT_LIMITS } from './runtime-context-limits.js'

loadRepoDotEnv()

const PositiveInteger = z.coerce.number().int().positive()
const Port = PositiveInteger.max(65_535)
const EnabledFlag = z.preprocess(
  (value) => value === undefined ? undefined : value === '1' || value === 'true',
  z.boolean(),
)
const TraceSampleRatio = z.coerce.number().min(0).max(1)
const RestartContextTurns = PositiveInteger
  .min(RESTART_CONTEXT_LIMITS.minTurns)
  .max(RESTART_CONTEXT_LIMITS.maxTurns)

export const RuntimeConfigSchema = z.object({
  port: Port.default(5181),
  httpJsonBodyLimitBytes: PositiveInteger.default(1024 * 1024),
  maxSessions: PositiveInteger.default(50),
  questionTimeoutMs: PositiveInteger.default(10 * 60_000),
  interruptTimeoutMs: PositiveInteger.default(10_000),
  heartbeatMs: PositiveInteger.default(5_000),
  eventReplayLimit: PositiveInteger.default(1_000),
  eventRetentionCount: PositiveInteger.default(10_000),
  sqliteBusyTimeoutMs: PositiveInteger.default(5_000),
  maxQueuedTurnsPerSession: PositiveInteger.default(32),
  maxQueuedIntentBytes: PositiveInteger.default(256 * 1024),
  maxQueuedBytesPerSession: PositiveInteger.default(2 * 1024 * 1024),
  maxAgentEventBytesPerTurn: PositiveInteger.default(8 * 1024 * 1024),
  maxRestartContextBytes: PositiveInteger.default(1024 * 1024),
  maxRestartContextTurns: RestartContextTurns.default(32),
  workspaceFileLimit: PositiveInteger.default(2_000),
  workspaceTraversalDepth: PositiveInteger.default(32),
  maxCanvasRevisionsPerPage: PositiveInteger.default(100),
  observability: z.object({
    enabled: EnabledFlag.default(false),
    collectorEndpoint: z.string().url().default('http://127.0.0.1:4318'),
    serviceName: z.string().trim().min(1).max(100).default('design-agent-server'),
    serviceVersion: z.string().trim().min(1).max(100).default('0.1.0'),
    deploymentEnvironment: z.string().trim().min(1).max(100).default('development'),
    traceSampleRatio: TraceSampleRatio.default(1),
    scheduledDelayMs: PositiveInteger.default(1_000),
    exportTimeoutMs: PositiveInteger.default(10_000),
    maxQueueSize: PositiveInteger.default(2_048),
    maxExportBatchSize: PositiveInteger.default(256),
  }).strict(),
  agentExecution: AgentExecutionConfigSchema,
}).superRefine((config, context) => {
  if (config.maxQueuedIntentBytes > config.httpJsonBodyLimitBytes) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maxQueuedIntentBytes'],
      message: 'maxQueuedIntentBytes must not exceed httpJsonBodyLimitBytes',
    })
  }
  if (config.maxQueuedIntentBytes > config.maxQueuedBytesPerSession) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maxQueuedBytesPerSession'],
      message: 'maxQueuedBytesPerSession must be at least maxQueuedIntentBytes',
    })
  }
  const mandatoryRestartBytes = (2 * config.maxQueuedIntentBytes)
    + RESTART_CONTEXT_LIMITS.envelopeReserveBytes
  if (config.maxRestartContextBytes < mandatoryRestartBytes) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maxRestartContextBytes'],
      message: 'maxRestartContextBytes must preserve one prompt and the latest direction',
    })
  }
  if (config.observability.maxExportBatchSize > config.observability.maxQueueSize) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['observability', 'maxExportBatchSize'],
      message: 'maxExportBatchSize must not exceed maxQueueSize',
    })
  }
})

export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>

export function parseRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  return RuntimeConfigSchema.parse({
    port: env.PORT,
    httpJsonBodyLimitBytes: env.DESIGN_AGENT_HTTP_JSON_BODY_LIMIT_BYTES,
    maxSessions: env.DESIGN_AGENT_MAX_SESSIONS,
    questionTimeoutMs: env.DESIGN_AGENT_QUESTION_TIMEOUT_MS,
    interruptTimeoutMs: env.DESIGN_AGENT_INTERRUPT_TIMEOUT_MS,
    heartbeatMs: env.DESIGN_AGENT_SSE_HEARTBEAT_MS,
    eventReplayLimit: env.DESIGN_AGENT_EVENT_REPLAY_LIMIT,
    eventRetentionCount: env.DESIGN_AGENT_EVENT_RETENTION_COUNT,
    sqliteBusyTimeoutMs: env.DESIGN_AGENT_SQLITE_BUSY_TIMEOUT_MS,
    maxQueuedTurnsPerSession: env.DESIGN_AGENT_MAX_QUEUED_TURNS,
    maxQueuedIntentBytes: env.DESIGN_AGENT_MAX_QUEUED_INTENT_BYTES,
    maxQueuedBytesPerSession: env.DESIGN_AGENT_MAX_QUEUED_BYTES_PER_SESSION,
    maxAgentEventBytesPerTurn: env.DESIGN_AGENT_MAX_AGENT_EVENT_BYTES_PER_TURN,
    maxRestartContextBytes: env.DESIGN_AGENT_MAX_RESTART_CONTEXT_BYTES,
    maxRestartContextTurns: env.DESIGN_AGENT_MAX_RESTART_CONTEXT_TURNS,
    workspaceFileLimit: env.DESIGN_AGENT_WORKSPACE_FILE_LIMIT,
    workspaceTraversalDepth: env.DESIGN_AGENT_WORKSPACE_TRAVERSAL_DEPTH,
    maxCanvasRevisionsPerPage: env.DESIGN_AGENT_MAX_CANVAS_REVISIONS_PER_PAGE,
    observability: {
      enabled: env.DESIGN_AGENT_OBSERVABILITY_ENABLED,
      collectorEndpoint: env.DESIGN_AGENT_OTEL_COLLECTOR_ENDPOINT,
      serviceName: env.DESIGN_AGENT_OTEL_SERVICE_NAME,
      serviceVersion: env.DESIGN_AGENT_OTEL_SERVICE_VERSION,
      deploymentEnvironment: env.DESIGN_AGENT_DEPLOYMENT_ENVIRONMENT ?? env.NODE_ENV,
      traceSampleRatio: env.DESIGN_AGENT_OTEL_TRACE_SAMPLE_RATIO,
      scheduledDelayMs: env.DESIGN_AGENT_OTEL_BATCH_DELAY_MS,
      exportTimeoutMs: env.DESIGN_AGENT_OTEL_EXPORT_TIMEOUT_MS,
      maxQueueSize: env.DESIGN_AGENT_OTEL_MAX_QUEUE_SIZE,
      maxExportBatchSize: env.DESIGN_AGENT_OTEL_MAX_EXPORT_BATCH_SIZE,
    },
    agentExecution: {
      maxTurns: env.DESIGN_AGENT_AGENT_MAX_TURNS,
      apiTimeoutMs: env.DESIGN_AGENT_API_TIMEOUT_MS,
      canvasScanIntervalMs: env.DESIGN_AGENT_CANVAS_SCAN_INTERVAL_MS,
      maxCanvasHtmlBytes: env.DESIGN_AGENT_MAX_CANVAS_HTML_BYTES,
      maxCanvasHtmlTotalBytes: env.DESIGN_AGENT_MAX_CANVAS_HTML_TOTAL_BYTES,
      maxCanvasProjectFileBytes: env.DESIGN_AGENT_MAX_CANVAS_PROJECT_FILE_BYTES,
      maxCanvasProjectTotalBytes: env.DESIGN_AGENT_MAX_CANVAS_PROJECT_TOTAL_BYTES,
      maxCanvasProjectFiles: env.DESIGN_AGENT_MAX_CANVAS_PROJECT_FILES,
      softStallTimeoutMs: env.DESIGN_AGENT_SOFT_STALL_TIMEOUT_MS,
      statusEventIntervalMs: env.DESIGN_AGENT_RUN_STATUS_EVENT_INTERVAL_MS,
      watchdogTimeoutMs: env.DESIGN_AGENT_WATCHDOG_TIMEOUT_MS,
      watchdogPollIntervalMs: env.DESIGN_AGENT_WATCHDOG_POLL_INTERVAL_MS
        ?? env.DESIGN_AGENT_WATCHDOG_TIMEOUT_MS,
      cleanupGraceTimeoutMs: env.DESIGN_AGENT_CLEANUP_GRACE_TIMEOUT_MS,
      terminationTimeoutMs: env.DESIGN_AGENT_TERMINATION_TIMEOUT_MS,
      toolFailureGuard: {
        mode: env.DESIGN_AGENT_TOOL_FAILURE_GUARD,
        guideAt: env.DESIGN_AGENT_TOOL_FAILURE_GUIDE_AT,
        denyAt: env.DESIGN_AGENT_TOOL_FAILURE_DENY_AT,
        stopAt: env.DESIGN_AGENT_TOOL_FAILURE_STOP_AT,
      },
    },
  })
}

export const runtimeConfig = parseRuntimeConfig()
