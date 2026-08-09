export interface ClaudeTelemetryContext {
  collectorEndpoint: string
  serviceName: string
  deploymentEnvironment: string
  turnId: string
  sessionId: string
  taskKind: string
}

const PRIVATE_PARENT_ENV_KEYS = [
  'LANGFUSE_PUBLIC_KEY',
  'LANGFUSE_SECRET_KEY',
] as const

const CONTENT_CAPTURE_ENV_KEYS = [
  'OTEL_LOG_USER_PROMPTS',
  'OTEL_LOG_ASSISTANT_RESPONSES',
  'OTEL_LOG_TOOL_DETAILS',
  'OTEL_LOG_TOOL_CONTENT',
] as const

export function buildClaudeProcessEnvironment(
  parent: NodeJS.ProcessEnv,
  context?: ClaudeTelemetryContext,
): NodeJS.ProcessEnv {
  const env = { ...parent }

  for (const key of PRIVATE_PARENT_ENV_KEYS) delete env[key]
  delete env.OTEL_LOG_RAW_API_BODIES
  for (const key of CONTENT_CAPTURE_ENV_KEYS) delete env[key]

  if (!context) return env

  const resourceAttributes = [
    env.OTEL_RESOURCE_ATTRIBUTES,
    resourceAttribute('service.name', context.serviceName),
    resourceAttribute('deployment.environment.name', context.deploymentEnvironment),
    resourceAttribute('design.turn_id', context.turnId),
    resourceAttribute('design.session_id', context.sessionId),
    resourceAttribute('design.task_kind', context.taskKind),
  ].filter((value): value is string => Boolean(value)).join(',')

  return {
    ...env,
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
    CLAUDE_CODE_OTEL_DIAG_STDERR: '1',
    OTEL_TRACES_EXPORTER: 'otlp',
    OTEL_LOGS_EXPORTER: 'otlp',
    OTEL_METRICS_EXPORTER: 'otlp',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
    OTEL_EXPORTER_OTLP_ENDPOINT: context.collectorEndpoint,
    OTEL_SERVICE_NAME: context.serviceName,
    OTEL_RESOURCE_ATTRIBUTES: resourceAttributes,
  }
}

function resourceAttribute(key: string, value: string): string {
  return `${key}=${encodeURIComponent(value)}`
}
