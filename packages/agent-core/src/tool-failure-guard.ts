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
  operationKey: string
  failedCallKeys: Set<string>
  count: number
  deniedCount: number
  safeSummary: string
  stableReason: StableFailureReason
  lastErrorSummary: string
}

export interface ToolFailureGuardOptions {
  mode?: ToolFailureGuardMode
  guideAt?: number
  denyAt?: number
  stopAt?: number
  maxTrackedOperations?: number
}

const DEFAULTS = {
  guideAt: 2,
  denyAt: 2,
  stopAt: 5,
  maxTrackedOperations: 128,
} as const

const OPERATION_TARGET_KEYS = [
  'file_path',
  'output_path',
  'project',
  'project_name',
  'skill_id',
  'taskId',
] as const

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
  return `{${entries.join(',')}}`
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function computeToolCallKey(toolName: string, input: Record<string, unknown>): string {
  return digest(`${toolName}:${stableJson(input)}`)
}

function normalizedOperationValue(value: unknown): unknown {
  return typeof value === 'string'
    ? value.trim().replace(/\\/g, '/')
    : value
}

/** Group retries by the resource or operation they affect, not incidental payload bytes. */
export function computeToolOperationKey(
  toolName: string,
  input: Record<string, unknown>,
): string {
  const identity: Record<string, unknown> = {}
  for (const key of OPERATION_TARGET_KEYS) {
    if (input[key] !== undefined) identity[key] = normalizedOperationValue(input[key])
  }

  if (input.path !== undefined) identity.path = normalizedOperationValue(input.path)
  if ((toolName === 'Glob' || toolName === 'Grep') && input.pattern !== undefined) {
    identity.pattern = normalizedOperationValue(input.pattern)
  }
  if (Object.keys(identity).length === 0) return computeToolCallKey(toolName, input)
  return digest(`${toolName}:${stableJson(identity)}`)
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

function correctionContext(record: FailureRecord, conclusion?: string): string {
  const nextStep: Record<StableFailureReason, string> = {
    path_not_found: '使用已有工具结果中的确切路径；如果目标应由本轮创建，先完成对应前置写入。',
    path_denied: '改用当前 workspace、当前 Skill 或已授权设计库中的路径；不要通过别名或路径变体重试。',
    command_exit_nonzero: '根据退出信息修改命令参数或输入文件，不能重复执行相同命令。',
    invalid_input: '按照工具 schema 修正缺失或非法字段，并确保下一次输入与本次不同。',
    mcp_error: '根据 MCP 返回的具体错误修正 Host Contract 参数或前置状态。',
    unknown: '根据错误正文改变相关输入、目标或执行方法；下一次调用必须与本次有实质差异。',
  }
  return [
    '<runtime-correction>',
    `${record.safeSummary} 已以相同原因失败 ${record.count} 次。`,
    `最近错误：${record.lastErrorSummary}`,
    `下一步：${nextStep[record.stableReason]}`,
    ...(conclusion ? [conclusion] : []),
    '</runtime-correction>',
  ].join('\n')
}

export class ToolFailureGuard {
  private readonly mode: ToolFailureGuardMode
  private readonly guideAt: number
  private readonly denyAt: number
  private readonly stopAt: number
  private readonly maxTrackedOperations: number
  private readonly terminalToolUseIds = new Set<string>()
  private readonly failuresByOperation = new Map<string, FailureRecord>()
  private stopDecision: Extract<ToolFailureDecision, { action: 'stop' }> | undefined

  constructor(options: ToolFailureGuardOptions = {}) {
    this.mode = options.mode ?? 'enforce'
    this.guideAt = options.guideAt ?? DEFAULTS.guideAt
    this.denyAt = options.denyAt ?? DEFAULTS.denyAt
    this.stopAt = options.stopAt ?? DEFAULTS.stopAt
    this.maxTrackedOperations = options.maxTrackedOperations ?? DEFAULTS.maxTrackedOperations
  }

  beforeUse(toolName: string, input: Record<string, unknown>, toolUseId: string): ToolFailureDecision {
    if (this.mode !== 'enforce') return { action: 'allow' }
    if (this.stopDecision) return this.stopDecision

    const callKey = computeToolCallKey(toolName, input)
    const operationKey = computeToolOperationKey(toolName, input)
    const record = this.failuresByOperation.get(operationKey)
    if (
      !record
      || record.count < this.denyAt
      || !record.failedCallKeys.has(callKey)
    ) return { action: 'allow' }

    const attempt = record.count + record.deniedCount + 1
    record.deniedCount += 1
    this.terminalToolUseIds.add(toolUseId)

    if (attempt >= this.stopAt) {
      this.stopDecision = {
        action: 'stop',
        count: attempt,
        reason: correctionContext(record, `相同调用已累计尝试 ${attempt} 次，已停止本轮执行。`),
      }
      return this.stopDecision
    }
    return {
      action: 'deny',
      count: attempt,
      reason: correctionContext(record, `相同调用已累计尝试 ${attempt} 次，本次不再执行。`),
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
    const operationKey = computeToolOperationKey(args.toolName, args.input)
    const stableReason = normalizeStableFailureReason(args.error)
    const existing = this.failuresByOperation.get(operationKey)
    const record: FailureRecord = existing ?? {
      operationKey,
      failedCallKeys: new Set<string>(),
      count: 0,
      deniedCount: 0,
      safeSummary: safeToolSummary(args.toolName, args.input),
      stableReason,
      lastErrorSummary: safeErrorSummary(args.error),
    }
    record.failedCallKeys.add(callKey)
    record.count += 1
    record.stableReason = stableReason
    record.lastErrorSummary = safeErrorSummary(args.error)
    this.remember(record)

    const attempts = record.count + record.deniedCount
    if (this.mode === 'enforce' && attempts >= this.stopAt) {
      this.stopDecision = {
        action: 'stop',
        count: attempts,
        reason: correctionContext(record, `同一操作已累计失败 ${attempts} 次，已停止本轮执行。`),
      }
      return this.stopDecision
    }
    if (this.mode === 'enforce' && attempts >= this.guideAt) {
      return {
        action: 'guide',
        count: attempts,
        context: correctionContext(record),
      }
    }
    return { action: 'allow' }
  }

  recordSuccess(toolName: string, input: Record<string, unknown>, toolUseId: string): void {
    this.terminalToolUseIds.add(toolUseId)
    this.failuresByOperation.delete(computeToolOperationKey(toolName, input))
  }

  get failureCount(): number {
    let highest = 0
    for (const record of this.failuresByOperation.values()) {
      highest = Math.max(highest, record.count + record.deniedCount)
    }
    return highest
  }

  get isStopped(): boolean {
    return this.stopDecision !== undefined
  }

  hasObservedToolUse(toolUseId: string): boolean {
    return this.terminalToolUseIds.has(toolUseId)
  }

  private remember(record: FailureRecord): void {
    if (this.failuresByOperation.has(record.operationKey)) {
      this.failuresByOperation.delete(record.operationKey)
    } else if (this.failuresByOperation.size >= this.maxTrackedOperations) {
      const oldest = this.failuresByOperation.keys().next().value as string | undefined
      if (oldest) this.failuresByOperation.delete(oldest)
    }
    this.failuresByOperation.set(record.operationKey, record)
  }
}
