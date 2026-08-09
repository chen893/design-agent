import {
  ToolErrorCodeSchema,
  messageForToolErrorCode,
  type ToolErrorBody,
  type ToolErrorCode,
} from '@design-agent/shared'

type ToolErrorProjectionInput = {
  code?: unknown
  message?: unknown
  attempt?: unknown
}

type ClassificationRule = {
  code: ToolErrorCode
  patterns: readonly RegExp[]
}

const CLASSIFICATION_RULES: readonly ClassificationRule[] = [
  {
    code: 'TOOL_PATH_DENIED',
    patterns: [
      /(?:outside|beyond) (?:the )?(?:workspace|project root|allowed (?:path|directory|scope))/i,
      /(?:path|directory).*(?:not allowed|disallowed|restricted|unsafe)/i,
      /(?:path|directory) traversal/i,
      /escapes? (?:the )?(?:workspace|project root)/i,
      /not within (?:the )?(?:workspace|project root)/i,
      /(?:超出|逃逸|越界).*(?:工作区|项目根目录|允许范围)/,
    ],
  },
  {
    code: 'TOOL_AUTHENTICATION_FAILED',
    patterns: [
      /authentication (?:failed|failure)/i,
      /invalid (?:api )?(?:key|token|credential)/i,
      /invalid credentials?/i,
      /unauthori[sz]ed/i,
      /(?:http|status(?: code)?)\s*[:=]?\s*401\b/i,
      /认证失败|未认证|身份验证失败/,
    ],
  },
  {
    code: 'TOOL_CONFIGURATION_REQUIRED',
    patterns: [
      /(?:api key|access token|credential|configuration|config).*(?:missing|not set|unset|required|未配置|缺少)/i,
      /(?:missing|not set|unset).*(?:api key|access token|credential|configuration|config)/i,
      /\b[A-Z][A-Z0-9_]*(?:KEY|TOKEN|CREDENTIAL|CONFIG)\b.*(?:missing|not set|unset|required)/i,
      /(?:配置|凭据|密钥|令牌).*(?:缺少|未设置|未配置|必需)/,
    ],
  },
  {
    code: 'TOOL_PERMISSION_DENIED',
    patterns: [
      /\b(?:EACCES|EPERM)\b/i,
      /permission denied/i,
      /operation not permitted/i,
      /access (?:is )?denied/i,
      /\bunauthori[sz]ed\b/i,
      /\bforbidden\b/i,
      /(?:owned by the host runtime|extension is not allowed)/i,
      /(?:无权限|权限不足|拒绝访问)/,
      /(?:http|status(?: code)?)\s*[:=]?\s*403\b/i,
    ],
  },
  {
    code: 'TOOL_RESOURCE_NOT_FOUND',
    patterns: [
      /\b(?:ENOENT|ENOTDIR)\b/i,
      /no such file or directory/i,
      /(?:file|directory|resource|project|page) not found/i,
      /(?:cannot|can't|could not|couldn't) find\b/i,
      /\bdoes not exist\b/i,
      /\bnot installed\b/i,
      /(?:不存在|未找到)/,
      /(?:http|status(?: code)?)\s*[:=]?\s*404\b/i,
    ],
  },
  {
    code: 'TOOL_RESOURCE_EXISTS',
    patterns: [
      /\bEEXIST\b/i,
      /\balready exists?\b/i,
      /\b(?:file|directory|resource) exists?\b/i,
      /\bduplicate (?:name|entry|resource|key)\b/i,
      /已存在/,
      /(?:http|status(?: code)?)\s*[:=]?\s*409\b/i,
    ],
  },
  {
    code: 'TOOL_INVALID_INPUT',
    patterns: [
      /\bEINVAL\b/i,
      /\binvalid (?:argument|input|parameter|request|option|value|format|schema)\b/i,
      /\bvalidation (?:failed|error)\b/i,
      /\bmissing required (?:field|property|parameter|argument)\b/i,
      /\brequired (?:field|property|parameter|argument).*(?:missing|expected)\b/i,
      /\b(?:parameter|argument|field|property|path|pattern|prompt|input|name|id) is required\b/i,
      /\bbad request\b/i,
      /(?:参数|输入|格式).*(?:无效|错误)|校验失败/,
      /(?:http|status(?: code)?)\s*[:=]?\s*400\b/i,
    ],
  },
  {
    code: 'TOOL_TIMEOUT',
    patterns: [
      /\b(?:ETIMEDOUT|ESOCKETTIMEDOUT)\b/i,
      /\btime(?:d)?[ -]?out\b/i,
      /\bdeadline exceeded\b/i,
      /超时/,
      /(?:http|status(?: code)?)\s*[:=]?\s*(?:408|504)\b/i,
    ],
  },
  {
    code: 'TOOL_UNAVAILABLE',
    patterns: [
      /\b(?:ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN)\b/i,
      /\bservice (?:is )?(?:temporarily )?unavailable\b/i,
      /\btemporarily unavailable\b/i,
      /\b(?:connection refused|connection reset|socket hang up|network error|fetch failed)\b/i,
      /\b(?:rate limit(?:ed)?|too many requests)\b/i,
      /(?:服务.*不可用|网络(?:错误|异常))/,
      /(?:http|status(?: code)?)\s*[:=]?\s*(?:429|500|501|502|503|505)\b/i,
    ],
  },
]

const GENERIC_ERROR_CODE: ToolErrorCode = 'TOOL_EXECUTION_FAILED'

/**
 * Convert Agent/SDK diagnostics into a stable browser contract. Raw diagnostics
 * are only used as classification input and are never copied into the result.
 */
export function projectPublicToolError(input: ToolErrorProjectionInput): ToolErrorBody {
  const parsedCode = ToolErrorCodeSchema.safeParse(input.code)
  const sourceCode = parsedCode.success ? parsedCode.data : GENERIC_ERROR_CODE
  const code = sourceCode === GENERIC_ERROR_CODE
    ? classifyExecutionFailure(input.message)
    : sourceCode
  const attempt = typeof input.attempt === 'number'
    && Number.isInteger(input.attempt)
    && input.attempt > 0
      ? input.attempt
      : undefined
  return {
    v: 1,
    code,
    message: messageForToolErrorCode(code),
    ...(attempt !== undefined ? { attempt } : {}),
  }
}

/**
 * Merge an inferred tool-result classification without replacing a concrete
 * error already recorded by the authoritative tool-error event.
 */
export function preferSpecificToolError(
  current: ToolErrorBody | undefined,
  incoming: ToolErrorBody,
): ToolErrorBody {
  if (!current || current.code === GENERIC_ERROR_CODE) return incoming
  return {
    ...current,
    attempt: highestAttempt(current.attempt, incoming.attempt),
  }
}

/**
 * A typed tool-error event is authoritative over text inferred from a later or
 * earlier tool-result part. A generic event still yields to a concrete result.
 */
export function preferExplicitToolError(
  current: ToolErrorBody | undefined,
  incoming: ToolErrorBody,
): ToolErrorBody {
  if (incoming.code === GENERIC_ERROR_CODE) {
    return preferSpecificToolError(current, incoming)
  }
  return {
    ...incoming,
    attempt: highestAttempt(current?.attempt, incoming.attempt),
  }
}

function highestAttempt(
  current: number | undefined,
  incoming: number | undefined,
): number | undefined {
  if (current === undefined) return incoming
  if (incoming === undefined) return current
  return Math.max(current, incoming)
}

function classifyExecutionFailure(message: unknown): ToolErrorCode {
  if (typeof message !== 'string') return GENERIC_ERROR_CODE
  for (const rule of CLASSIFICATION_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(message))) return rule.code
  }
  return GENERIC_ERROR_CODE
}
