import { z } from 'zod'

/** Stable error codes shared by API + SSE + UI mapping */
export const AppErrorCodeSchema = z.enum([
  'SESSION_BUSY',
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
  message: z.string(),
  detail: z.string().optional(),
})

export type AppErrorBody = z.infer<typeof AppErrorBodySchema>

export const ToolErrorCodeSchema = z.enum([
  'TOOL_PERMISSION_DENIED',
  'TOOL_PATH_DENIED',
  'TOOL_EXECUTION_FAILED',
  'TOOL_RETRY_BLOCKED',
])
export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>

export const ToolErrorBodySchema = z.object({
  v: z.literal(1),
  code: ToolErrorCodeSchema,
  message: z.string(),
  attempt: z.number().int().positive().optional(),
})
export type ToolErrorBody = z.infer<typeof ToolErrorBodySchema>

/** Error form for async boundaries that must preserve a stable AppError code. */
export class AppError extends Error {
  readonly code: AppErrorCode
  readonly body: AppErrorBody

  constructor(body: AppErrorBody) {
    super(body.message)
    this.name = 'AppError'
    this.code = body.code
    this.body = body
  }
}

const DEFAULT_MESSAGES: Record<AppErrorCode, string> = {
  SESSION_BUSY: 'Agent 正在执行中，请等待完成或先停止',
  SESSION_NOT_FOUND: '会话不存在或已被删除',
  VALIDATION: '请求参数有误，请检查后重试',
  AGENT_FAILED: '设计任务执行失败，可重试或新建会话',
  AGENT_TOOL_LOOP: '工具连续失败，已停止本轮执行，请调整目标后继续',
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

export function appError(
  code: AppErrorCode,
  message?: string,
  detail?: string,
): AppErrorBody {
  return {
    v: 1,
    code,
    message: message ?? DEFAULT_MESSAGES[code],
    ...(detail ? { detail } : {}),
  }
}

export function messageForCode(code: AppErrorCode): string {
  return DEFAULT_MESSAGES[code]
}

export function toolError(
  code: ToolErrorCode,
  message: string,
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

  if (status === 404) return appError('NOT_FOUND', undefined, bodyText)
  if (status === 409) return appError('SESSION_BUSY', undefined, bodyText)
  if (status === 400) return appError('VALIDATION', undefined, bodyText)
  if (status === 0 || status >= 500) {
    return appError('NETWORK', undefined, bodyText || `HTTP ${status}`)
  }
  return appError('INTERNAL', undefined, bodyText || `HTTP ${status}`)
}
