import type {
  ChatSession, DesignLibrary, Message, SSEEvent,
  AppSettings, AppErrorBody,
} from '@design-agent/shared'
import { appError, fromHttpFailure } from '@design-agent/shared'

const API_BASE = '/api'
const JSON_HEADERS = { 'Content-Type': 'application/json' } as const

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
  timeout = 30000,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      const body = appError('NETWORK', '请求超时，请检查服务后重试', `timeout=${timeout}ms`)
      throw new ApiError(0, body.message, body)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text()
    const body = fromHttpFailure(res.status, text)
    throw new ApiError(res.status, body.message, body)
  }
  return res.json()
}

/** 发起 GET 请求并解析 JSON */
async function getJSON<T>(path: string): Promise<T> {
  return json<T>(await fetchWithTimeout(`${API_BASE}${path}`))
}

/** 发起 POST 请求（JSON body）并解析 JSON */
async function postJSON<T>(path: string, body?: unknown): Promise<T> {
  return json<T>(await fetchWithTimeout(`${API_BASE}${path}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: body ? JSON.stringify(body) : undefined,
  }))
}

/** 发起 POST 请求（JSON body），不解析响应体 */
async function postVoid(path: string, body?: unknown): Promise<void> {
  const res = await fetchWithTimeout(`${API_BASE}${path}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const text = await res.text()
    const errBody = fromHttpFailure(res.status, text)
    throw new ApiError(res.status, errBody.message, errBody)
  }
}

export const api = {
  async listSessions(): Promise<ChatSession[]> {
    return getJSON('/sessions')
  },

  async createSession(title?: string): Promise<ChatSession> {
    return postJSON('/sessions', { title: title || '新建设计' })
  },

  async deleteSession(id: string): Promise<void> {
    await json(await fetchWithTimeout(`${API_BASE}/sessions/${id}`, { method: 'DELETE' }))
  },

  async stopSession(id: string): Promise<void> {
    await json(await fetchWithTimeout(`${API_BASE}/sessions/${id}/stop`, { method: 'POST' }))
  },

  async getSession(id: string): Promise<ChatSession> {
    return getJSON(`/sessions/${id}`)
  },

  async updateSession(id: string, patch: {
    designLibrary?: string | null
    designSkillId?: string | null
  }): Promise<ChatSession> {
    return json(await fetchWithTimeout(`${API_BASE}/sessions/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }))
  },

  async getMessages(sessionId: string): Promise<Message[]> {
    return getJSON(`/sessions/${sessionId}/messages`)
  },

  async sendMessage(
    sessionId: string,
    text: string,
    designLibrary?: string,
    designSkillId?: string,
  ): Promise<{ messageId: string; userMessageId: string }> {
    return postJSON(`/sessions/${sessionId}/messages`, { text, designLibrary, designSkillId })
  },

  /** Steer：向运行中的 agent 注入排队指令；成功返回权威 messageId */
  async steerSession(sessionId: string, text: string): Promise<{ messageId: string }> {
    return postJSON(`/sessions/${sessionId}/steer`, { text })
  },

  async answerQuestion(sessionId: string, answers: string[]): Promise<void> {
    await postVoid(`/sessions/${sessionId}/answer`, { answers })
  },

  async listDesignLibraries(): Promise<DesignLibrary[]> {
    return getJSON('/design-libraries')
  },

  // ===== 设计 Skill =====

  async listDesignSkills(): Promise<import('@design-agent/shared').DesignSkillInfo[]> {
    return getJSON('/skills/design')
  },

  async installDesignSkill(body: {
    skillId: string
    skillMd: string
    resources?: Record<string, string>
  }): Promise<{ ok: boolean; path: string }> {
    return postJSON('/skills/design/install', body)
  },

  async uninstallDesignSkill(skillId: string): Promise<{ ok: boolean }> {
    return postJSON('/skills/design/uninstall', { skillId })
  },

  // ===== 配置 =====

  async getSettings(): Promise<AppSettings> {
    return getJSON('/settings')
  },

  async saveSettings(settings: AppSettings): Promise<{ ok: boolean }> {
    return postJSON('/settings', settings)
  },

  async getWorkspaceFiles(sessionId: string, path = '/workspace'): Promise<string[]> {
    return getJSON(`/sessions/${sessionId}/files?path=${encodeURIComponent(path)}`)
  },

  async readFile(sessionId: string, path: string): Promise<string> {
    const res = await fetchWithTimeout(
      `${API_BASE}/sessions/${sessionId}/files/read?path=${encodeURIComponent(path)}`,
    )
    if (!res.ok) {
      const text = await res.text()
      const body = fromHttpFailure(res.status, text)
      throw new ApiError(res.status, body.message, body)
    }
    return res.text()
  },

  /**
   * 订阅 SSE 事件流
   * 返回 unsubscribe 函数
   * onEnd: 流正常结束（非 abort）时回调，用于检测"流结束但未收到 finish 事件"的异常
   */
  subscribeEvents(
    sessionId: string,
    onEvent: (event: SSEEvent) => void,
    onError?: (err: Error) => void,
    onEnd?: () => void,
    onOpen?: () => void,
  ): () => void {
    const controller = new AbortController()
    const decoder = new TextDecoder()
    let buffer = ''

    ;(async () => {
      try {
        const res = await fetch(`${API_BASE}/sessions/${sessionId}/events`, {
          signal: controller.signal,
          headers: { Accept: 'text/event-stream' },
        })
        if (!res.ok) {
          const text = await res.text()
          const body = fromHttpFailure(res.status, text)
          throw new ApiError(res.status, body.message, body)
        }
        if (!res.body) throw new Error('No SSE body')
        onOpen?.()

        const reader = res.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const blocks = buffer.split('\n\n')
          buffer = blocks.pop() || ''
          for (const block of blocks) {
            const event = parseSSEBlock(block)
            if (event) onEvent(event)
          }
        }
        // 流正常结束（非 abort）：通知调用方检查是否需要兜底
        if (!controller.signal.aborted) {
          onEnd?.()
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          onError?.(err as Error)
        }
      }
    })()

    return () => controller.abort()
  },
}

function parseSSEBlock(block: string): SSEEvent | null {
  let eventType = ''
  let dataStr = ''
  for (const line of block.split('\n')) {
    if (line.startsWith('event: ')) eventType = line.slice(7)
    else if (line.startsWith('data: ')) dataStr += line.slice(6)
  }
  if (!eventType || !dataStr) return null
  try {
    const data = JSON.parse(dataStr)
    return { type: eventType, data } as SSEEvent
  } catch {
    return null
  }
}
