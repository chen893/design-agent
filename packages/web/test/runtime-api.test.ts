import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSession, RuntimeEvent, RuntimeStreamFrame } from '../src/types'
import { ApiError, api } from '../src/shared/api/client'

const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const TURN_ID = '00000000-0000-4000-8000-000000000002'
const MESSAGE_ID = '00000000-0000-4000-8000-000000000003'
const SOURCE_TURN_ID = '00000000-0000-4000-8000-000000000004'
const QUESTION_ID = '00000000-0000-4000-8000-000000000005'
const ITEM_ID = '00000000-0000-4000-8000-000000000006'

function session(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: SESSION_ID,
    title: 'Test session',
    activity: 'idle',
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

class FakeEventSource {
  static latest: FakeEventSource | undefined

  readonly url: string
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  private listeners = new Map<string, EventListener>()

  constructor(url: string | URL) {
    this.url = String(url)
    FakeEventSource.latest = this
  }

  addEventListener(type: string, listener: EventListener) {
    this.listeners.set(type, listener)
  }

  emit(type: string, payload: unknown) {
    this.listeners.get(type)?.({ data: JSON.stringify(payload) } as MessageEvent<string>)
  }

  close() {
    this.closed = true
  }
}

describe('runtime API client', () => {
  beforeEach(() => {
    vi.stubGlobal('EventSource', FakeEventSource)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    FakeEventSource.latest = undefined
  })

  it('submits a typed turn and validates the complete response projection', async () => {
    const response = {
      admitted: true,
      turn: {
        id: TURN_ID,
        sessionId: SESSION_ID,
        state: 'queued',
        recoveryMode: 'none',
        createdAt: 101,
      },
      session: session({ activity: 'running', activeTurnId: TURN_ID, latestTurnId: TURN_ID }),
    }
    const fetchMock = vi.fn(async () => jsonResponse(response, 202))
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.submitTurn(SESSION_ID, 'request-1', {
      type: 'recover',
      sourceTurnId: SOURCE_TURN_ID,
    })).resolves.toEqual(response)

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`/api/sessions/${SESSION_ID}/turns`)
    expect(JSON.parse(String(init?.body))).toEqual({
      requestId: 'request-1',
      intent: { type: 'recover', sourceTurnId: SOURCE_TURN_ID },
    })
  })

  it('lets the server assign the title for a blank session', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(session()))
    vi.stubGlobal('fetch', fetchMock)

    await api.createSession('   ')

    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({})
  })

  it('answers an identified question without a synthetic version', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    await api.answerQuestion(SESSION_ID, QUESTION_ID, [
      { itemId: ITEM_ID, values: ['A', 'B'] },
    ])

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`/api/sessions/${SESSION_ID}/questions/${QUESTION_ID}/answer`)
    expect(JSON.parse(String(init?.body))).toEqual({
      answers: [{ itemId: ITEM_ID, values: ['A', 'B'] }],
    })
  })

  it('cancels a question explicitly instead of submitting empty answers', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    await api.cancelQuestion(SESSION_ID, QUESTION_ID)

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`/api/sessions/${SESSION_ID}/questions/${QUESTION_ID}/cancel`)
    expect(JSON.parse(String(init?.body))).toEqual({})
  })

  it('opens from the bootstrap cursor and forwards a valid persisted event', () => {
    const onEvent = vi.fn()
    const unsubscribe = api.subscribeEvents(SESSION_ID, 41, onEvent)
    const source = FakeEventSource.latest!
    const event: RuntimeEvent = {
      type: 'turn.finish',
      data: { messageId: MESSAGE_ID, outcome: 'ok' },
      seq: 42,
      sessionId: SESSION_ID,
      turnId: TURN_ID,
      occurredAt: 123,
    }

    source.emit('turn.finish', event)

    expect(source.url).toBe(`/api/sessions/${SESSION_ID}/events?after=41`)
    expect(onEvent).toHaveBeenCalledWith(event)
    unsubscribe()
    expect(source.closed).toBe(true)
  })

  it('forwards stream.reset as a control frame without inventing a sequence', () => {
    const onEvent = vi.fn()
    api.subscribeEvents(SESSION_ID, 41, onEvent)
    const frame: RuntimeStreamFrame = {
      type: 'stream.reset',
      data: { reason: 'cursor_expired', cursor: 80 },
      sessionId: SESSION_ID,
      occurredAt: 124,
    }

    FakeEventSource.latest!.emit('stream.reset', frame)

    expect(onEvent).toHaveBeenCalledWith(frame)
  })

  it('uses a non-reserved wire name for runtime error events', () => {
    const onEvent = vi.fn()
    api.subscribeEvents(SESSION_ID, 0, onEvent)
    const event: RuntimeEvent = {
      type: 'error',
      data: {
        scope: 'run',
        error: { v: 1, code: 'AGENT_FAILED', message: 'Provider rejected the request' },
      },
      seq: 1,
      sessionId: SESSION_ID,
      turnId: TURN_ID,
      occurredAt: 123,
    }

    FakeEventSource.latest!.emit('runtime.error', event)

    expect(onEvent).toHaveBeenCalledWith(event)
  })

  it('forwards persisted run status events', () => {
    const onEvent = vi.fn()
    api.subscribeEvents(SESSION_ID, 0, onEvent)
    const event: RuntimeEvent = {
      type: 'run.status',
      data: {
        phase: 'retrying',
        health: 'degraded',
        lastTransportAt: 123,
        lastProgressAt: 100,
        retry: {
          attempt: 2,
          maxRetries: 10,
          retryAt: 5_123,
          reason: 'connection',
        },
      },
      seq: 1,
      sessionId: SESSION_ID,
      turnId: TURN_ID,
      occurredAt: 123,
    }

    FakeEventSource.latest!.emit('run.status', event)

    expect(onEvent).toHaveBeenCalledWith(event)
  })

  it('reports malformed frames instead of applying partial runtime state', () => {
    const onEvent = vi.fn()
    const onError = vi.fn()
    api.subscribeEvents(SESSION_ID, 0, onEvent, onError)

    FakeEventSource.latest!.emit('turn.finish', {
      type: 'turn.finish',
      data: { messageId: MESSAGE_ID, outcome: 'ok' },
      seq: 1,
      sessionId: SESSION_ID,
      occurredAt: 123,
    })

    expect(onEvent).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      message: '运行时事件格式无效',
    }))
  })

  it('rejects private fields accidentally returned in a public session DTO', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse([{
      ...session(),
      workspacePath: '/private/runtime/session',
    }])))

    await expect(api.listSessions()).rejects.toMatchObject<Partial<ApiError>>({
      name: 'ApiError',
      status: 200,
      message: '服务返回了无效响应',
    })
  })
})
