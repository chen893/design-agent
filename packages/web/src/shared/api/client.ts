import type {
  ChatSession, DesignLibrary, SessionBootstrap, RuntimeStreamFrame, TurnIntent, QuestionAnswer,
  AppSettings, AppSettingsUpdate, AppErrorBody, DesignSkillInfo, SubmitTurnResponse,
  CanvasHistoryRequest, CanvasMutationRequest, CanvasOperationResult,
  CanvasHistoryState,
} from '@design-agent/shared'
import {
  AppSettingsSchema,
  ChatSessionListSchema,
  ChatSessionSchema,
  CanvasOperationResultSchema,
  CanvasHistoryStateSchema,
  DesignLibraryListSchema,
  DesignSkillInfoListSchema,
  OkResponseSchema,
  RUNTIME_STREAM_WIRE_EVENTS,
  RuntimeStreamFrameSchema,
  SessionBootstrapSchema,
  SubmitTurnResponseSchema,
  WorkspaceFilesResponseSchema,
  appError,
  fromHttpFailure,
} from '@design-agent/shared'

const API_BASE = '/api'
const JSON_HEADERS = { 'Content-Type': 'application/json' } as const
const DEFAULT_HTTP_TIMEOUT_MS = 30_000

interface ResponseSchema<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: { message: string } }
}

/**
 * API 错误：携带 HTTP 状态码与可选 AppErrorBody，
 * 便于调用方按状态码 / 错误码分类处理。
 */
export class ApiError extends Error {
  status: number
  body?: AppErrorBody
  constructor(status: number, message: string, body?: AppErrorBody) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

/**
 * 带超时控制的 fetch：用 AbortController 在 timeout 毫秒后中止请求，
 * 避免网络 hang 住时前端无限等待。
 */
async function fetchWithTimeout(
  url: string,
  options?: RequestInit,
  timeout = DEFAULT_HTTP_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      const body = appError('NETWORK', '请求超时，请检查服务后重试')
      throw new ApiError(0, body.message, body)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

async function json<T>(res: Response, schema: ResponseSchema<T>): Promise<T> {
  if (!res.ok) {
    const text = await res.text()
    const body = fromHttpFailure(res.status, text)
    throw new ApiError(res.status, body.message, body)
  }
  let value: unknown
  try {
    value = await res.json()
  } catch (error) {
    console.error('[api] response was not valid JSON:', error)
    const body = appError('INTERNAL', '服务返回了无效响应')
    throw new ApiError(res.status, body.message, body)
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    console.error('[api] response schema mismatch:', parsed.error.message)
    const body = appError('INTERNAL', '服务返回了无效响应')
    throw new ApiError(res.status, body.message, body)
  }
  return parsed.data
}

/** 发起 GET 请求并解析 JSON */
async function getJSON<T>(path: string, schema: ResponseSchema<T>): Promise<T> {
  return json(await fetchWithTimeout(`${API_BASE}${path}`), schema)
}

/** 发起 POST 请求（JSON body）并解析 JSON */
async function postJSON<T>(path: string, schema: ResponseSchema<T>, body?: unknown): Promise<T> {
  return json(await fetchWithTimeout(`${API_BASE}${path}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  }), schema)
}

/** 发起 POST 请求（JSON body），不解析响应体 */
async function postVoid(path: string, body?: unknown): Promise<void> {
  const res = await fetchWithTimeout(`${API_BASE}${path}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text()
    const errBody = fromHttpFailure(res.status, text)
    throw new ApiError(res.status, errBody.message, errBody)
  }
  await json(res, OkResponseSchema)
}

export const api = {
  async listSessions(): Promise<ChatSession[]> {
    return getJSON('/sessions', ChatSessionListSchema)
  },

  async createSession(title?: string): Promise<ChatSession> {
    const normalizedTitle = title?.trim()
    return postJSON(
      '/sessions',
      ChatSessionSchema,
      normalizedTitle ? { title: normalizedTitle } : {},
    )
  },

  async deleteSession(id: string): Promise<void> {
    await json(
      await fetchWithTimeout(`${API_BASE}/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      OkResponseSchema,
    )
  },

  async getSession(id: string): Promise<ChatSession> {
    return getJSON(`/sessions/${encodeURIComponent(id)}`, ChatSessionSchema)
  },

  async updateSession(id: string, patch: {
    designLibrary?: string | null
    designSkillId?: string | null
  }): Promise<ChatSession> {
    return json(await fetchWithTimeout(`${API_BASE}/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }), ChatSessionSchema)
  },

  async getSessionBootstrap(sessionId: string): Promise<SessionBootstrap> {
    return getJSON(
      `/sessions/${encodeURIComponent(sessionId)}/bootstrap`,
      SessionBootstrapSchema,
    )
  },

  async submitTurn(
    sessionId: string,
    requestId: string,
    intent: TurnIntent,
  ): Promise<SubmitTurnResponse> {
    return postJSON(
      `/sessions/${encodeURIComponent(sessionId)}/turns`,
      SubmitTurnResponseSchema,
      { requestId, intent },
    )
  },

  async stopTurn(sessionId: string, turnId: string): Promise<void> {
    await postVoid(
      `/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/stop`,
    )
  },

  async mutateCanvas(
    sessionId: string,
    request: CanvasMutationRequest,
  ): Promise<CanvasOperationResult> {
    return postJSON(
      `/sessions/${encodeURIComponent(sessionId)}/canvas/operations`,
      CanvasOperationResultSchema,
      request,
    )
  },

  async getCanvasHistory(sessionId: string): Promise<CanvasHistoryState> {
    return getJSON(
      `/sessions/${encodeURIComponent(sessionId)}/canvas/history`,
      CanvasHistoryStateSchema,
    )
  },

  async changeCanvasHistory(
    sessionId: string,
    request: CanvasHistoryRequest,
  ): Promise<CanvasOperationResult> {
    return postJSON(
      `/sessions/${encodeURIComponent(sessionId)}/canvas/history`,
      CanvasOperationResultSchema,
      request,
    )
  },

  async answerQuestion(
    sessionId: string,
    questionId: string,
    answers: QuestionAnswer[],
  ): Promise<void> {
    await postVoid(
      `/sessions/${encodeURIComponent(sessionId)}/questions/${encodeURIComponent(questionId)}/answer`,
      { answers },
    )
  },

  async cancelQuestion(
    sessionId: string,
    questionId: string,
  ): Promise<void> {
    await postVoid(
      `/sessions/${encodeURIComponent(sessionId)}/questions/${encodeURIComponent(questionId)}/cancel`,
      {},
    )
  },

  async listDesignLibraries(): Promise<DesignLibrary[]> {
    return getJSON('/design-libraries', DesignLibraryListSchema)
  },

  // ===== 设计 Skill =====

  async listDesignSkills(): Promise<DesignSkillInfo[]> {
    return getJSON('/skills/design', DesignSkillInfoListSchema)
  },

  async uninstallDesignSkill(skillId: string): Promise<{ ok: boolean }> {
    return postJSON('/skills/design/uninstall', OkResponseSchema, { skillId })
  },

  // ===== 配置 =====

  async getSettings(): Promise<AppSettings> {
    return getJSON('/settings', AppSettingsSchema)
  },

  async saveSettings(settings: AppSettingsUpdate): Promise<{ ok: boolean }> {
    return postJSON('/settings', OkResponseSchema, settings)
  },

  async getWorkspaceFiles(
    sessionId: string,
  ): Promise<{ files: string[]; truncated: boolean }> {
    return getJSON(
      `/sessions/${encodeURIComponent(sessionId)}/files`,
      WorkspaceFilesResponseSchema,
    )
  },

  async readCanvasContent(contentUrl: string): Promise<string> {
    const res = await fetchWithTimeout(contentUrl)
    if (!res.ok) {
      const text = await res.text()
      const body = fromHttpFailure(res.status, text)
      throw new ApiError(res.status, body.message, body)
    }
    return res.text()
  },

  /** Subscribe from a durable cursor. The caller reconnects with its latest cursor. */
  subscribeEvents(
    sessionId: string,
    after: number,
    onEvent: (event: RuntimeStreamFrame) => void,
    onError?: (err: Error) => void,
    onOpen?: () => void,
  ): () => void {
    const source = new EventSource(
      `${API_BASE}/sessions/${encodeURIComponent(sessionId)}/events?after=${encodeURIComponent(after)}`,
    )
    let closed = false
    const handleEvent = (raw: Event) => {
      try {
        const value: unknown = JSON.parse((raw as MessageEvent<string>).data)
        const parsed = RuntimeStreamFrameSchema.safeParse(value)
        if (!parsed.success) throw new Error('运行时事件格式无效')
        if (parsed.data.sessionId !== sessionId) throw new Error('运行时事件会话不匹配')
        onEvent(parsed.data)
      } catch (error) {
        onError?.(error instanceof Error ? error : new Error('无效的运行时事件'))
      }
    }

    for (const type of RUNTIME_STREAM_WIRE_EVENTS) source.addEventListener(type, handleEvent)
    source.onopen = () => onOpen?.()
    source.onerror = () => {
      if (closed) return
      source.close()
      onError?.(new Error('运行时事件连接已断开'))
    }

    return () => {
      closed = true
      source.close()
    }
  },
}
