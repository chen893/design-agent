import { describe, expect, it } from 'vitest'
import { buildClaudeProcessEnvironment } from '../src/claude-telemetry.js'

describe('Claude CLI telemetry environment', () => {
  it('keeps credentials out of the child process and enforces content privacy', () => {
    const env = buildClaudeProcessEnvironment({
      PATH: '/usr/bin',
      LANGFUSE_PUBLIC_KEY: 'pk-private',
      LANGFUSE_SECRET_KEY: 'sk-private',
      OTEL_LOG_RAW_API_BODIES: '1',
      OTEL_LOG_USER_PROMPTS: '1',
      OTEL_RESOURCE_ATTRIBUTES: 'region=local',
    }, {
      collectorEndpoint: 'http://127.0.0.1:4318',
      serviceName: 'design-agent-server-claude',
      deploymentEnvironment: 'test',
      turnId: 'turn-1',
      sessionId: 'session-1',
      taskKind: 'design',
    })

    expect(env).toMatchObject({
      PATH: '/usr/bin',
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
      CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
      CLAUDE_CODE_OTEL_DIAG_STDERR: '1',
      OTEL_TRACES_EXPORTER: 'otlp',
      OTEL_LOGS_EXPORTER: 'otlp',
      OTEL_METRICS_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
    })
    expect(env.LANGFUSE_PUBLIC_KEY).toBeUndefined()
    expect(env.LANGFUSE_SECRET_KEY).toBeUndefined()
    expect(env.OTEL_LOG_RAW_API_BODIES).toBeUndefined()
    expect(env.OTEL_LOG_USER_PROMPTS).toBeUndefined()
    expect(env.OTEL_LOG_ASSISTANT_RESPONSES).toBeUndefined()
    expect(env.OTEL_LOG_TOOL_DETAILS).toBeUndefined()
    expect(env.OTEL_LOG_TOOL_CONTENT).toBeUndefined()
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toContain('region=local')
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toContain('design.turn_id=turn-1')
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toContain('design.session_id=session-1')
  })

  it('still strips observability secrets when export is disabled', () => {
    const env = buildClaudeProcessEnvironment({
      LANGFUSE_SECRET_KEY: 'secret',
      OTEL_LOG_RAW_API_BODIES: '1',
    })

    expect(env.LANGFUSE_SECRET_KEY).toBeUndefined()
    expect(env.OTEL_LOG_RAW_API_BODIES).toBeUndefined()
    expect(env.OTEL_LOG_USER_PROMPTS).toBeUndefined()
    expect(env.CLAUDE_CODE_ENABLE_TELEMETRY).toBeUndefined()
  })
})
