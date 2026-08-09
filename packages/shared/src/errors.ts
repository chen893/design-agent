import { z } from 'zod'
import { RUNTIME_PROTOCOL_LIMITS } from './runtime-limits.js'

/** Stable error codes shared by API + SSE + UI mapping */
export const AppErrorCodeSchema = z.enum([
  'SESSION_BUSY',
  'SESSION_QUEUE_FULL',
  'REQUEST_ID_CONFLICT',
  'RECOVERY_NOT_ALLOWED',
  'QUESTION_STALE',
  'SESSION_NOT_FOUND',
  'VALIDATION',
  'AGENT_FAILED',
  'AGENT_TOOL_LOOP',
  'AGENT_STOPPED',
  'AGENT_WATCHDOG',
  'NETWORK',
  'SSE_DISCONNECTED',
  'SSE_RECONNECT',
  'ASK_USER_TIMEOUT',
  'ASK_USER_CANCELLED',
  'INTERNAL',
  'NOT_FOUND',
])

export type AppErrorCode = z.infer<typeof AppErrorCodeSchema>

export const AppErrorBodySchema = z.object({
  v: z.literal(1),
  code: AppErrorCodeSchema,
  message: z.string().trim().min(1).max(RUNTIME_PROTOCOL_LIMITS.failureMessageCharacters),
}).strict()

export type AppErrorBody = z.infer<typeof AppErrorBodySchema>

export const ToolErrorCodeSchema = z.enum([
  'TOOL_PERMISSION_DENIED',
  'TOOL_PATH_DENIED',
  'TOOL_RESOURCE_NOT_FOUND',
  'TOOL_RESOURCE_EXISTS',
  'TOOL_INVALID_INPUT',
  'TOOL_TIMEOUT',
  'TOOL_UNAVAILABLE',
  'TOOL_AUTHENTICATION_FAILED',
  'TOOL_CONFIGURATION_REQUIRED',
  'TOOL_EXECUTION_FAILED',
  'TOOL_RETRY_BLOCKED',
])
export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>

export const ToolErrorBodySchema = z.object({
  v: z.literal(1),
  code: ToolErrorCodeSchema,
  message: z.string().trim().min(1).max(RUNTIME_PROTOCOL_LIMITS.toolErrorCharacters),
  attempt: z.number().int().positive().optional(),
}).strict()
export type ToolErrorBody = z.infer<typeof ToolErrorBodySchema>

/** Error form for async boundaries that must preserve a stable AppError code. */
export class AppError extends Error {
  readonly code: AppErrorCode
  readonly body: AppErrorBody
  readonly reason?: string

  constructor(body: AppErrorBody, options: { reason?: string } = {}) {
    super(body.message)
    this.name = 'AppError'
    this.code = body.code
    this.body = body
    this.reason = options.reason
  }
}

const DEFAULT_MESSAGES: Record<AppErrorCode, string> = {
  SESSION_BUSY: 'Agent 正在执行中，请等待完成或先停止',
  SESSION_QUEUE_FULL: '待执行指令已达上限，请等待当前任务推进后再试',
  REQUEST_ID_CONFLICT: '该请求标识已用于另一条指令',
  RECOVERY_NOT_ALLOWED: '该回合不能恢复',
  QUESTION_STALE: '问题已关闭、已过期或已被其他操作处理',
  SESSION_NOT_FOUND: '会话不存在或已被删除',
  VALIDATION: '请求参数有误，请检查后重试',
  AGENT_FAILED: '设计任务执行失败，可重试或新建会话',
  AGENT_TOOL_LOOP: '同一工具操作连续失败，本轮已停止',
  AGENT_STOPPED: '已停止执行',
  AGENT_WATCHDOG: '长时间无进展，已自动停止，可重试',
  NETWORK: '网络异常，请检查服务是否已启动（pnpm dev）',
  SSE_DISCONNECTED: '实时连接已断开，后台可能仍在执行',
  SSE_RECONNECT: '正在重新同步会话状态',
  ASK_USER_TIMEOUT: '等待回答超时，请重新发送或继续对话',
  ASK_USER_CANCELLED: '已取消回答',
  INTERNAL: '服务内部错误，请稍后重试',
  NOT_FOUND: '资源不存在',
}

const DEFAULT_TOOL_MESSAGES: Record<ToolErrorCode, string> = {
  TOOL_PERMISSION_DENIED: 'Agent 请求的操作不在当前任务权限内，平台已阻止',
  TOOL_PATH_DENIED: 'Agent 请求访问当前工作区之外的路径，平台已阻止',
  TOOL_RESOURCE_NOT_FOUND: 'Agent 请求的文件或资源不存在，本次调用未完成',
  TOOL_RESOURCE_EXISTS: '目标文件或资源已存在，本次创建未执行',
  TOOL_INVALID_INPUT: '工具参数不符合要求，本次调用未执行',
  TOOL_TIMEOUT: '工具执行超过时间限制，本次调用已停止',
  TOOL_UNAVAILABLE: '工具依赖的服务暂时不可用，本次调用未完成',
  TOOL_AUTHENTICATION_FAILED: '工具依赖的服务认证失败，本次调用未完成',
  TOOL_CONFIGURATION_REQUIRED: '工具缺少运行所需配置，本次调用未完成',
  TOOL_EXECUTION_FAILED: '工具调用失败；具体原因已反馈给 Agent',
  TOOL_RETRY_BLOCKED: '同一工具操作连续失败，平台已停止重复调用',
}

export function appError(
  code: AppErrorCode,
  message?: string,
): AppErrorBody {
  return {
    v: 1,
    code,
    message: message ?? DEFAULT_MESSAGES[code],
  }
}

export function messageForCode(code: AppErrorCode): string {
  return DEFAULT_MESSAGES[code]
}

export function messageForToolErrorCode(code: ToolErrorCode): string {
  return DEFAULT_TOOL_MESSAGES[code]
}

export function toolError(
  code: ToolErrorCode,
  message = DEFAULT_TOOL_MESSAGES[code],
  opts?: { attempt?: number },
): ToolErrorBody {
  return {
    v: 1,
    code,
    message,
    ...(opts?.attempt ? { attempt: opts.attempt } : {}),
  }
}

/** Map HTTP status + optional body to a user-facing AppErrorBody */
export function fromHttpFailure(status: number, bodyText: string): AppErrorBody {
  try {
    const parsed = JSON.parse(bodyText) as unknown
    const result = AppErrorBodySchema.safeParse(parsed)
    if (result.success) return result.data
    if (parsed && typeof parsed === 'object' && 'error' in parsed) {
      const err = (parsed as { error?: unknown }).error
      const nested = AppErrorBodySchema.safeParse(err)
      if (nested.success) return nested.data
    }
  } catch {
    // not JSON
  }

  if (status === 404) return appError('NOT_FOUND')
  if (status === 409) return appError('SESSION_BUSY')
  if (status === 400 || status === 413 || status === 415) return appError('VALIDATION')
  if (status === 429) return appError('SESSION_QUEUE_FULL')
  if (status === 0) return appError('NETWORK')
  if (status === 502 || status === 503 || status === 504) {
    return appError('NETWORK', '服务暂时不可用，请稍后重试')
  }
  return appError('INTERNAL')
}
