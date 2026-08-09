import type { ActiveRunStatus } from '../../types'
import type { RunRetryReason } from '@design-agent/shared'

export type RuntimeConnection = 'connecting' | 'connected' | 'reconnecting' | 'offline'

export interface RunStatusPresentation {
  label: string
  detail?: string
  tone: 'neutral' | 'active' | 'warning'
}

export function describeRunStatus(input: {
  runStatus: ActiveRunStatus | null
  runtimeConnection: RuntimeConnection
  now: number
}): RunStatusPresentation | null {
  const { runStatus, runtimeConnection, now } = input
  if (runtimeConnection === 'offline') {
    return {
      label: '本地服务连接已断开',
      detail: '任务可能仍在后台执行，连接恢复后会自动同步',
      tone: 'warning',
    }
  }
  if (runtimeConnection === 'reconnecting') {
    return {
      label: '正在重新连接本地服务',
      detail: '任务可能仍在后台执行',
      tone: 'warning',
    }
  }
  if (runtimeConnection === 'connecting') {
    return { label: '正在连接本地服务', tone: 'neutral' }
  }
  if (!runStatus) return null

  const { status } = runStatus
  if (status.phase === 'retrying' && status.retry) {
    const seconds = Math.max(0, Math.ceil((status.retry.retryAt - now) / 1_000))
    return {
      label: retryLabel(status.retry.reason),
      detail: `正在进行第 ${status.retry.attempt}/${status.retry.maxRetries} 次重试，约 ${seconds} 秒后继续`,
      tone: 'warning',
    }
  }
  if (status.phase === 'stalled') {
    const seconds = Math.max(0, Math.floor((now - status.lastProgressAt) / 1_000))
    return {
      label: '模型响应较慢',
      detail: `最近生成进展在 ${seconds} 秒前，仍在监测连接`,
      tone: 'warning',
    }
  }

  const labels = {
    connecting: '正在连接模型',
    requesting: '正在等待模型响应',
    thinking: '正在分析',
    generating: '正在生成',
    tool_running: '正在执行操作',
    waiting_for_user: '等待你的选择',
  } as const
  const phase = status.phase as keyof typeof labels
  return {
    label: labels[phase] ?? '正在执行',
    tone: status.health === 'degraded' ? 'warning' : 'active',
  }
}

function retryLabel(reason: RunRetryReason): string {
  if (reason === 'rate_limit') return '模型请求较多'
  if (reason === 'overloaded') return '模型服务繁忙'
  if (reason === 'timeout') return '模型响应超时'
  return '模型连接不稳定'
}
