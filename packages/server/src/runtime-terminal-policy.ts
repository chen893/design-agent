import type { AgentRunDoneResult } from '@design-agent/agent-core'
import {
  RUNTIME_PROTOCOL_LIMITS,
  type RecoveryMode,
  type RuntimeFailureKind,
} from '@design-agent/shared'
import type { RuntimeTurnFailure } from './runtime-records.js'

type FailureRecoveryPolicy = 'provider_context' | 'requires_user_input'

const FAILURE_RECOVERY_POLICIES = {
  tool_loop: 'requires_user_input',
  api_error: 'provider_context',
  provider_error: 'provider_context',
  max_turns: 'provider_context',
  max_budget: 'requires_user_input',
  structured_output: 'provider_context',
  control_stream: 'provider_context',
  question_timeout: 'requires_user_input',
  watchdog: 'provider_context',
  agent_error: 'provider_context',
  completion_incomplete: 'provider_context',
  start_failed: 'provider_context',
} satisfies Record<RuntimeFailureKind, FailureRecoveryPolicy>

const PUBLIC_FAILURE_MESSAGES = {
  tool_loop: '同一工具操作连续失败，本轮已停止',
  api_error: '模型服务暂时不可用',
  provider_error: '模型执行失败',
  max_turns: '已达到最大轮次限制，任务未完成',
  max_budget: '已达到预算上限，任务未完成',
  structured_output: '模型未能返回有效结果',
  control_stream: '工具授权连接已中断，本轮已停止',
  question_timeout: '等待回答超时，本轮已停止',
  watchdog: '长时间无进展，本轮已停止',
  agent_error: 'Agent 执行失败',
  completion_incomplete: '任务未满足平台交付条件',
  start_failed: 'Agent 启动失败',
} satisfies Record<RuntimeFailureKind, string>

export function publicRuntimeFailureMessage(kind: RuntimeFailureKind): string {
  return PUBLIC_FAILURE_MESSAGES[kind]
}

export function sanitizeRunFailure(
  failure: Extract<AgentRunDoneResult, { status: 'failed' }>['failure'],
): RuntimeTurnFailure {
  const diagnostics = [failure.message, failure.detail]
    .filter((value): value is string => Boolean(value))
    .join('\n')
  return {
    kind: failure.kind,
    message: publicRuntimeFailureMessage(failure.kind),
    ...(diagnostics
      ? { detail: diagnostics.slice(0, RUNTIME_PROTOCOL_LIMITS.failureDetailCharacters) }
      : {}),
  }
}

export function recoveryModeForResult(input: {
  state: 'succeeded' | 'cancelled' | 'failed' | 'interrupted'
  providerSessionId?: string
  failureKind?: RuntimeFailureKind
}): RecoveryMode {
  if (input.state === 'succeeded' || input.state === 'cancelled') return 'none'
  if (input.state === 'failed') {
    if (!input.failureKind) throw new Error('Failed terminal result is missing its failure kind')
    if (FAILURE_RECOVERY_POLICIES[input.failureKind] === 'requires_user_input') {
      return 'requires_user_input'
    }
  }
  return input.providerSessionId ? 'resume' : 'restart_with_context'
}
