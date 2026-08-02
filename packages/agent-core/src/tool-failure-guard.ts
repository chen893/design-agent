import { createHash } from 'node:crypto'

export type ToolFailureGuardMode = 'off' | 'observe' | 'enforce'
export type ToolFailureKind = 'permission' | 'execution'
export type StableFailureReason =
  | 'path_not_found'
  | 'path_denied'
  | 'command_exit_nonzero'
  | 'invalid_input'
  | 'mcp_error'
  | 'unknown'

export type ToolFailureDecision =
  | { action: 'allow' }
  | { action: 'guide'; count: number; context: string }
  | { action: 'deny'; count: number; reason: string }
  | { action: 'stop'; count: number; reason: string }

interface FailureRecord {
  failureKey: string
  callKey: string
  toolName: string
  count: number
  deniedCount: number
  lastToolUseId: string
  lastAt: number
  safeSummary: string
  stableReason: StableFailureReason
  lastErrorSummary: string
}

export interface ToolFailureGuardOptions {
  mode?: ToolFailureGuardMode
  guideAt?: number
  denyAt?: number
  stopAt?: number
  totalFailureLimit?: number
  maxRecords?: number
}

const DEFAULTS = {
  guideAt: 2,
  denyAt: 2,
  stopAt: 5,
  totalFailureLimit: 12,
  maxRecords: 256,
} as const

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string') {
      return JSON.stringify(value.replace(/\s+/g, ' ').trim().slice(0, 2_048))
    }
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.slice(0, 50).map(stableJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 50)
    .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
  return `{${entries.join(',')}}`
}

function relevantInput(toolName: string, input: Record<string, unknown>): unknown {
  const pick = (...keys: string[]) => Object.fromEntries(
    keys.filter((key) => key in input).map((key) => [key, input[key]]),
  )
  if (toolName === 'Read' || toolName === 'Write') return pick('file_path')
  if (toolName === 'Edit') return pick('file_path', 'old_string')
  if (toolName === 'Grep') return pick('path', 'pattern')
  if (toolName === 'Glob') return pick('path', 'pattern')
  if (toolName === 'Bash') return pick('command')
  return input
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

export function computeToolCallKey(toolName: string, input: Record<string, unknown>): string {
  return digest(`${toolName}:${stableJson(relevantInput(toolName, input))}`)
}

export function normalizeStableFailureReason(error: string): StableFailureReason {
  if (/permission|denied|not allowed|outside|越界|拒绝/i.test(error)) return 'path_denied'
  if (/not found|no such file|enoent|不存在/i.test(error)) return 'path_not_found'
  if (/invalid|validation|required|参数|格式/i.test(error)) return 'invalid_input'
  if (/exit code|exited with|command failed|non.?zero/i.test(error)) return 'command_exit_nonzero'
  if (/mcp|tool error|structuredcontent|iserror/i.test(error)) return 'mcp_error'
  return 'unknown'
}

function safeToolSummary(toolName: string, input: Record<string, unknown>): string {
  const target = input.file_path ?? input.path ?? input.pattern
  if (typeof target === 'string' && target.trim()) return `${toolName} ${target.trim().slice(0, 160)}`
  return toolName
}

function safeErrorSummary(error: string): string {
  return error.replace(/\s+/g, ' ').trim().slice(0, 300) || '未提供错误详情'
}

function correctionContext(record: FailureRecord): string {
  const nextStep: Record<StableFailureReason, string> = {
    path_not_found: '使用已有工具结果中的确切路径；如果目标应由本轮创建，先完成对应前置写入。',
    path_denied: '改用当前 workspace、当前 Skill 或已授权设计库中的路径；不要通过别名或路径变体重试。',
    command_exit_nonzero: '根据退出信息修改命令参数或输入文件，不能重复执行相同命令。',
    invalid_input: '按照工具 schema 修正缺失或非法字段，并确保下一次输入与本次不同。',
    mcp_error: '根据 MCP 返回的具体错误修正 Host Contract 参数或前置状态。',
    unknown: '根据错误正文改变相关输入、目标或执行方法；下一次调用必须与本次有实质差异。',
  }
  return [
    `${record.safeSummary} 已以相同原因失败 ${record.count} 次。`,
    `最近错误：${record.lastErrorSummary}`,
    `下一步：${nextStep[record.stableReason]}`,
  ].join('\n')
}

export class ToolFailureGuard {
  private readonly mode: ToolFailureGuardMode
  private readonly guideAt: number
  private readonly denyAt: number
  private readonly stopAt: number
  private readonly totalFailureLimit: number
  private readonly maxRecords: number
  private readonly records = new Map<string, FailureRecord>()
  private readonly terminalToolUseIds = new Set<string>()
  private totalFailures = 0
  private stopped = false

  constructor(options: ToolFailureGuardOptions = {}) {
    this.mode = options.mode ?? 'enforce'
    this.guideAt = options.guideAt ?? DEFAULTS.guideAt
    this.denyAt = options.denyAt ?? DEFAULTS.denyAt
    this.stopAt = options.stopAt ?? DEFAULTS.stopAt
    this.totalFailureLimit = options.totalFailureLimit ?? DEFAULTS.totalFailureLimit
    this.maxRecords = options.maxRecords ?? DEFAULTS.maxRecords
  }

  beforeUse(toolName: string, input: Record<string, unknown>, toolUseId: string): ToolFailureDecision {
    if (this.mode !== 'enforce') return { action: 'allow' }
    if (this.stopped || this.totalFailures >= this.totalFailureLimit) {
      this.stopped = true
      return {
        action: 'stop',
        count: this.totalFailures,
        reason: `工具已累计失败 ${this.totalFailures} 次，已停止本轮执行。请检查目标和前置条件后再继续。`,
      }
    }

    const callKey = computeToolCallKey(toolName, input)
    const record = this.mostRepeatedRecord(callKey)
    if (!record || record.count < this.denyAt) return { action: 'allow' }

    const attempt = record.count + record.deniedCount + 1
    record.deniedCount += 1
    record.lastToolUseId = toolUseId
    record.lastAt = Date.now()
    this.totalFailures += 1
    this.terminalToolUseIds.add(toolUseId)

    if (attempt >= this.stopAt || this.totalFailures >= this.totalFailureLimit) {
      this.stopped = true
      return {
        action: 'stop',
        count: attempt,
        reason: `${correctionContext(record)}\n相同调用已累计尝试 ${attempt} 次，已停止本轮执行。`,
      }
    }
    return {
      action: 'deny',
      count: attempt,
      reason: `${correctionContext(record)}\n相同调用已累计尝试 ${attempt} 次，本次不再执行。`,
    }
  }

  recordFailure(args: {
    toolName: string
    input: Record<string, unknown>
    toolUseId: string
    kind: ToolFailureKind
    error: string
  }): ToolFailureDecision {
    if (this.mode === 'off' || this.terminalToolUseIds.has(args.toolUseId)) return { action: 'allow' }
    this.terminalToolUseIds.add(args.toolUseId)

    const callKey = computeToolCallKey(args.toolName, args.input)
    const stableReason = normalizeStableFailureReason(args.error)
    const failureKey = digest(`${callKey}:${args.kind}:${stableReason}`)
    const existing = this.records.get(failureKey)
    const record: FailureRecord = existing ?? {
      failureKey,
      callKey,
      toolName: args.toolName,
      count: 0,
      deniedCount: 0,
      lastToolUseId: args.toolUseId,
      lastAt: Date.now(),
      safeSummary: safeToolSummary(args.toolName, args.input),
      stableReason,
      lastErrorSummary: safeErrorSummary(args.error),
    }
    record.count += 1
    record.lastToolUseId = args.toolUseId
    record.lastAt = Date.now()
    record.lastErrorSummary = safeErrorSummary(args.error)
    this.records.delete(failureKey)
    this.records.set(failureKey, record)
    this.totalFailures += 1
    this.evictOldestRecords()

    if (this.mode === 'enforce' && this.totalFailures >= this.totalFailureLimit) {
      this.stopped = true
      return {
        action: 'stop',
        count: this.totalFailures,
        reason: `工具已累计失败 ${this.totalFailures} 次，已停止本轮执行。`,
      }
    }
    if (this.mode === 'enforce' && record.count >= this.guideAt) {
      return {
        action: 'guide',
        count: record.count,
        context: correctionContext(record),
      }
    }
    return { action: 'allow' }
  }

  recordSuccess(toolName: string, input: Record<string, unknown>, toolUseId: string): void {
    if (this.terminalToolUseIds.has(toolUseId)) return
    this.terminalToolUseIds.add(toolUseId)
    const callKey = computeToolCallKey(toolName, input)
    for (const [failureKey, record] of this.records) {
      if (record.callKey === callKey) this.records.delete(failureKey)
    }
  }

  get failureCount(): number {
    return this.totalFailures
  }

  get isStopped(): boolean {
    return this.stopped
  }

  hasObservedToolUse(toolUseId: string): boolean {
    return this.terminalToolUseIds.has(toolUseId)
  }

  private mostRepeatedRecord(callKey: string): FailureRecord | undefined {
    let selected: FailureRecord | undefined
    for (const record of this.records.values()) {
      if (record.callKey !== callKey) continue
      if (!selected || record.count + record.deniedCount > selected.count + selected.deniedCount) {
        selected = record
      }
    }
    return selected
  }

  private evictOldestRecords(): void {
    while (this.records.size > this.maxRecords) {
      const oldest = this.records.keys().next().value as string | undefined
      if (!oldest) break
      this.records.delete(oldest)
    }
  }
}
