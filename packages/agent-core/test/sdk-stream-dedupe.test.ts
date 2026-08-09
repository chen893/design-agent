import { describe, expect, it, vi } from 'vitest'
import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'
import type { Part, SSEEvent } from '@design-agent/shared'
import { AgentTerminalLatch } from '../src/agent-terminal.js'
import { HostCompletionGate } from '../src/host-completion.js'
import { handleSDKMessage, type SdkMessageContext } from '../src/sdk-message-handler.js'

type SDKResultSuccess = Extract<SDKResultMessage, { subtype: 'success' }>
type SDKResultError = Exclude<SDKResultMessage, { subtype: 'success' }>

function createCtx(
  onEvent: (e: SSEEvent) => void,
  interruptReason: 'user' | 'superseded' | 'shutdown' | null = null,
  onProviderSessionId: SdkMessageContext['onProviderSessionId'] = async () => {},
): SdkMessageContext {
  const completionGate = readyCompletionGate()
  return {
    designSessionId: 's1',
    assistantMessageId: 'a1',
    onEvent,
    onProviderSessionId,
    generatedFiles: new Map(),
    workspacePath: '/tmp/ws',
    toolUseMap: new Map(),
    toolPartIds: new Map(),
    toolInputMap: new Map(),
    streamParts: [],
    reasoningStartedAt: new Map(),
    reportedToolErrorIds: new Set(),
    streamAssistantUuid: { current: null },
    promptQueue: { noteResult: () => {} },
    projectDeviceType: { current: 'desktop' },
    providerSessionId: { current: null },
    terminalLatch: new AgentTerminalLatch(),
    completionGate,
    getInterruptReason: () => interruptReason,
  }
}

function readyCompletionGate(): HostCompletionGate {
  const gate = new HostCompletionGate('design', '/tmp/ws')
  gate.recordHostValidation({
    ok: true,
    projectDir: '/tmp/ws/project',
    pageCount: 1,
    readyPageCount: 1,
    issues: [],
  })
  return gate
}

function successResult(overrides: Partial<SDKResultSuccess> = {}): SDKResultSuccess {
  return {
    type: 'result',
    subtype: 'success',
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: false,
    api_error_status: null,
    num_turns: 1,
    result: 'Agent completed',
    stop_reason: null,
    total_cost_usd: 0,
    usage: {} as SDKResultSuccess['usage'],
    modelUsage: {},
    permission_denials: [],
    terminal_reason: 'completed',
    uuid: 'result-1',
    session_id: 'c1',
    ...overrides,
  }
}

function executionErrorResult(overrides: Partial<SDKResultError> = {}): SDKResultError {
  return {
    type: 'result',
    subtype: 'error_during_execution',
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: true,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0,
    usage: {} as SDKResultError['usage'],
    modelUsage: {},
    permission_denials: [],
    errors: ['Provider stopped before completing the turn'],
    uuid: 'result-error-1',
    session_id: 'c1',
    ...overrides,
  }
}

function textUpserts(events: SSEEvent[]): Part[] {
  return events
    .filter((e): e is Extract<SSEEvent, { type: 'part.upsert' }> => e.type === 'part.upsert')
    .map((e) => e.data.part)
    .filter((p) => p.type === 'text' || p.type === 'reasoning')
}

describe('stream diagnostics', () => {
  it('does not log every redacted thinking token heartbeat', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const ctx = createCtx(() => {})
      for (let token = 1; token <= 3; token += 1) {
        await handleSDKMessage({
          type: 'system',
          subtype: 'thinking_tokens',
          estimated_tokens: token,
          estimated_tokens_delta: 1,
          session_id: 'c1',
        } as any, ctx)
      }
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })
})

describe('orphan thinking_delta seeding', () => {
  it('creates a reasoning part when thinking_delta arrives without content_block_start', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid: 'asst-orphan',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'chunk-1' },
        },
      } as any,
      ctx,
    )

    const upserts = events.filter((e) => e.type === 'part.upsert')
    const deltas = events.filter((e) => e.type === 'part.delta')
    expect(upserts.length).toBeGreaterThanOrEqual(1)
    expect(deltas).toHaveLength(1)
    expect(deltas[0]).toMatchObject({
      type: 'part.delta',
      data: { field: 'reasoning', delta: 'chunk-1' },
    })
  })

  it('separates reasoning and text when a gateway reuses one block index', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))

    await handleSDKMessage({
      type: 'stream_event',
      uuid: 'assistant-reused-index',
      session_id: 'c1',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'planning' },
      },
    } as any, ctx)
    await handleSDKMessage({
      type: 'stream_event',
      uuid: 'assistant-reused-index',
      session_id: 'c1',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'ready' },
      },
    } as any, ctx)

    const parts = events
      .filter((event): event is Extract<SSEEvent, { type: 'part.upsert' }> => (
        event.type === 'part.upsert'
      ))
      .map((event) => event.data.part)
    const reasoning = parts.find((part) => part.type === 'reasoning')
    const text = parts.find((part) => part.type === 'text')
    expect(reasoning).toBeDefined()
    expect(text).toBeDefined()
    expect(text?.id).not.toBe(reasoning?.id)

    const deltas = events.filter((event) => event.type === 'part.delta')
    expect(deltas).toContainEqual(expect.objectContaining({
      data: expect.objectContaining({
        partId: reasoning?.id,
        field: 'reasoning',
        delta: 'planning',
      }),
    }))
    expect(deltas).toContainEqual(expect.objectContaining({
      data: expect.objectContaining({
        partId: text?.id,
        field: 'text',
        delta: 'ready',
      }),
    }))

    await handleSDKMessage({
      type: 'assistant',
      uuid: 'assistant-reused-index',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'planning' },
          { type: 'text', text: 'ready' },
        ],
      },
    } as any, ctx)

    const finalized = textUpserts(events)
    expect(new Set(finalized.map((part) => part.id))).toEqual(new Set([
      reasoning!.id,
      text!.id,
    ]))

    await handleSDKMessage({
      type: 'stream_event',
      uuid: 'next-assistant',
      session_id: 'c1',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'next' },
      },
    } as any, ctx)

    const nextText = textUpserts(events).at(-1)
    expect(nextText?.type).toBe('text')
    expect(nextText?.id).not.toBe(text?.id)
  })

  it('keeps stream part map when first assistant uuid binds after uuid-less stream events', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage(
      {
        type: 'stream_event',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '' },
        },
      } as any,
      ctx,
    )
    await handleSDKMessage(
      {
        type: 'stream_event',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'keep-me' },
        },
      } as any,
      ctx,
    )

    const thinkingId = textUpserts(events)[0]!.id
    expect(ctx.streamParts.map((part) => part.id)).toContain(thinkingId)

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'late-uuid',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{ type: 'thinking', thinking: 'keep-me' }],
        },
      } as any,
      ctx,
    )

    expect(ctx.streamParts).toHaveLength(0)
    const after = textUpserts(events)
    const uniqueIds = new Set(after.map((p) => p.id))
    expect(uniqueIds.has(thinkingId)).toBe(true)
    expect(
      [...uniqueIds].filter((id) => after.find((p) => p.id === id)?.type === 'reasoning'),
    ).toHaveLength(1)
  })
})

describe('expected stream metadata', () => {
  it('ignores signature_delta without reporting it as unhandled', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await handleSDKMessage(
      {
        type: 'stream_event',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'signature_delta', signature: 'opaque-provider-signature' },
        },
      } as any,
      ctx,
    )

    expect(events).toHaveLength(0)
    expect(log).not.toHaveBeenCalled()
    log.mockRestore()
  })
})

describe('uuid thrash mid-stream', () => {
  it('keeps one text part when stream_event uuid changes every delta', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))
    const chunks = ['Host', ' Contract', '清楚', '了', '：', 'workspace']

    for (let i = 0; i < chunks.length; i++) {
      await handleSDKMessage(
        {
          type: 'stream_event',
          uuid: `asst-thrash-${i}`,
          session_id: 'c1',
          parent_tool_use_id: null,
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: chunks[i] },
          },
        } as any,
        ctx,
      )
    }

    const textUpsertIds = new Set(
      events
        .filter((e): e is Extract<SSEEvent, { type: 'part.upsert' }> => e.type === 'part.upsert')
        .map((e) => e.data.part)
        .filter((p) => p.type === 'text')
        .map((p) => p.id),
    )
    expect(textUpsertIds.size).toBe(1)
    expect(ctx.streamParts.map((part) => part.id)).toContain([...textUpsertIds][0])

    const deltas = events.filter((e) => e.type === 'part.delta')
    expect(deltas).toHaveLength(chunks.length)
    expect(deltas.every((e) => e.type === 'part.delta' && e.data.partId === [...textUpsertIds][0])).toBe(true)
  })

  it('reuses the same part when content_block_start is retried before assistant finalization', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid: 'msg-1',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        },
      } as any,
      ctx,
    )
    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid: 'msg-1',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'first' },
        },
      } as any,
      ctx,
    )
    const firstId = textUpserts(events).at(-1)?.id
    expect(firstId).toBeTruthy()

    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid: 'msg-1-retry',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        },
      } as any,
      ctx,
    )
    const secondId = textUpserts(events).at(-1)?.id
    expect(secondId).toBeTruthy()
    expect(secondId).toBe(firstId)

    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid: 'msg-1-retry-thrash',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'second' },
        },
      } as any,
      ctx,
    )
    const lastDelta = events.filter((e) => e.type === 'part.delta').at(-1)
    expect(lastDelta).toMatchObject({
      type: 'part.delta',
      data: { partId: secondId, delta: 'second' },
    })

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'msg-1-final',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'second' }],
        },
      } as any,
      ctx,
    )
    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid: 'msg-2',
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        },
      } as any,
      ctx,
    )

    const nextMessageId = textUpserts(events).at(-1)?.id
    expect(nextMessageId).toBeTruthy()
    expect(nextMessageId).not.toBe(firstId)
  })
})

describe('stream + assistant message part dedupe', () => {
  it('collapses retried tool starts and retires superseded tool aliases', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))

    for (const toolUseId of ['write-attempt-1', 'write-attempt-2', 'write-attempt-3']) {
      await handleSDKMessage({
        type: 'stream_event',
        uuid: `stream-${toolUseId}`,
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: toolUseId, name: 'Write', input: {} },
        },
      } as any, ctx)
    }

    const streamedTools = events
      .filter((event): event is Extract<SSEEvent, { type: 'part.upsert' }> => (
        event.type === 'part.upsert' && event.data.part.type === 'tool'
      ))
      .map((event) => event.data.part)

    expect(streamedTools).toHaveLength(3)
    expect(new Set(streamedTools.map((part) => part.id)).size).toBe(1)
    expect(streamedTools.at(-1)?.toolUseId).toBe('write-attempt-3')

    await handleSDKMessage({
      type: 'assistant',
      uuid: 'write-final',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'write-final',
          name: 'Write',
          input: { file_path: '/tmp/ws/index.html', content: '<main />' },
        }],
      },
    } as any, ctx)

    const finalizedTool = events
      .filter((event): event is Extract<SSEEvent, { type: 'part.upsert' }> => (
        event.type === 'part.upsert' && event.data.part.type === 'tool'
      ))
      .map((event) => event.data.part)
      .at(-1)
    expect(finalizedTool?.id).toBe(streamedTools[0]?.id)
    expect(finalizedTool?.toolUseId).toBe('write-final')
    expect(finalizedTool?.state.input).toEqual({
      file_path: '/tmp/ws/index.html',
      content: '<main />',
    })
    expect([...ctx.toolPartIds.entries()]).toEqual([
      ['write-final', streamedTools[0]!.id],
    ])

    await handleSDKMessage({
      type: 'user',
      uuid: 'stale-write-result',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'write-attempt-3',
          content: 'stale attempt completed',
          is_error: false,
        }],
      },
    } as any, ctx)

    const afterStaleResult = events
      .filter((event): event is Extract<SSEEvent, { type: 'part.upsert' }> => (
        event.type === 'part.upsert' && event.data.part.type === 'tool'
      ))
      .map((event) => event.data.part)
      .at(-1)
    expect(afterStaleResult?.toolUseId).toBe('write-attempt-3')
    expect(afterStaleResult?.id).not.toBe(finalizedTool?.id)
  })

  it('does not broadcast partial tool JSON and keeps the final complete input', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))

    await handleSDKMessage({
      type: 'stream_event',
      uuid: 'write-stream',
      session_id: 'c1',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'write-1', name: 'Write', input: {} },
      },
    } as any, ctx)
    await handleSDKMessage({
      type: 'stream_event',
      uuid: 'write-stream',
      session_id: 'c1',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"content":"<html>' },
      },
    } as any, ctx)

    expect(events.filter((event) => event.type === 'part.delta')).toHaveLength(0)

    await handleSDKMessage({
      type: 'assistant',
      uuid: 'write-stream',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'write-1',
          name: 'Write',
          input: { file_path: '/tmp/ws/index.html', content: '<html></html>' },
        }],
      },
    } as any, ctx)

    const finalTool = events
      .filter((event): event is Extract<SSEEvent, { type: 'part.upsert' }> => event.type === 'part.upsert')
      .map((event) => event.data.part)
      .filter((part) => part.type === 'tool')
      .at(-1)
    expect(finalTool?.state.input).toEqual({
      file_path: '/tmp/ws/index.html',
      content: '<html></html>',
    })
  })

  it('reuses stream part ids when the final assistant message arrives', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))
    const uuid = 'asst-msg-1'

    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid,
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '' },
        },
      } as any,
      ctx,
    )
    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid,
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'plan A' },
        },
      } as any,
      ctx,
    )
    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid,
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text', text: '' },
        },
      } as any,
      ctx,
    )
    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid,
        session_id: 'c1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: 'hello' },
        },
      } as any,
      ctx,
    )

    const streamed = textUpserts(events)
    expect(streamed).toHaveLength(2)
    const thinkingId = streamed[0]!.id
    const textId = streamed[1]!.id

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid,
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'plan A' },
            { type: 'text', text: 'hello' },
          ],
        },
      } as any,
      ctx,
    )

    const after = textUpserts(events)
    const uniqueIds = new Set(after.map((p) => p.id))
    expect(uniqueIds.size).toBe(2)
    expect(uniqueIds.has(thinkingId)).toBe(true)
    expect(uniqueIds.has(textId)).toBe(true)

    const finalThinking = after.filter((p) => p.id === thinkingId)
    const finalText = after.filter((p) => p.id === textId)
    expect(finalThinking.at(-1)).toMatchObject({ type: 'reasoning', text: 'plan A' })
    expect(finalText.at(-1)).toMatchObject({ type: 'text', text: 'hello' })
  })
})

describe('assistant stop_reason=error', () => {
  it('latches the typed assistant error even without stop_reason=error', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))

    await handleSDKMessage({
      type: 'assistant',
      error: 'overloaded',
      uuid: 'assistant-overloaded',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        model: 'MiniMax-M3',
        stop_reason: null,
        content: [],
      },
    } as any, ctx)

    expect(ctx.terminalLatch.current).toEqual({
      status: 'failed',
      failure: {
        kind: 'api_error',
        message: '模型服务当前过载',
        detail: 'assistant error=overloaded',
      },
    })
    expect(events.filter((event) => event.type === 'error')).toHaveLength(1)
  })

  it('keeps streamed partial text private from the provider terminal diagnostic', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage({
      type: 'stream_event',
      uuid: 'assistant-error',
      session_id: 'c1',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '已完成首页，正在生成详情页。' },
      },
    } as any, ctx)
    await handleSDKMessage({
      type: 'assistant',
      uuid: 'assistant-error',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        model: 'MiniMax-M3',
        stop_reason: 'error',
        content: [{
          type: 'text',
          text: 'Upstream transport terminated before the response completed.',
        }],
      },
    } as any, ctx)

    expect(events).toContainEqual(expect.objectContaining({
      type: 'part.delta',
      data: expect.objectContaining({
        field: 'text',
        delta: '已完成首页，正在生成详情页。',
      }),
    }))
    expect(textUpserts(events).filter((part) => (
      part.type === 'text'
      && part.text === 'Upstream transport terminated before the response completed.'
    ))).toHaveLength(0)
    expect(ctx.terminalLatch.current).toEqual({
      status: 'failed',
      failure: {
        kind: 'provider_error',
        message: '模型生成中断，请重试',
        detail: 'Upstream transport terminated before the response completed.',
      },
    })
  })

  it('emits AGENT_FAILED once and latches the provider failure', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'a-think',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          model: 'MiniMax-M3',
          stop_reason: 'error',
          content: [{ type: 'thinking', thinking: 'continue building…' }],
        },
      } as any,
      ctx,
    )
    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'a-text',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          model: 'MiniMax-M3',
          stop_reason: 'error',
          content: [{ type: 'text', text: '继续构建 Dashboard。' }],
        },
      } as any,
      ctx,
    )

    const errors = events.filter((e): e is Extract<SSEEvent, { type: 'error' }> => e.type === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0]?.data.error).toMatchObject({
      code: 'AGENT_FAILED',
      message: '模型生成中断，请重试',
    })
    expect(ctx.terminalLatch.current).toEqual({
      status: 'failed',
      failure: {
        kind: 'provider_error',
        message: '模型生成中断，请重试',
        detail: 'assistant stop_reason=error',
      },
    })
  })

  it('ignores synthetic and sub-agent stop_reason=error', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'syn',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          model: '<synthetic>',
          stop_reason: 'error',
          content: [{ type: 'text', text: 'No response requested.' }],
        },
      } as any,
      ctx,
    )
    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'sub',
        session_id: 'c1',
        parent_tool_use_id: 'tool-parent',
        message: {
          role: 'assistant',
          model: 'MiniMax-M3',
          stop_reason: 'error',
          content: [{ type: 'text', text: 'sub failed' }],
        },
      } as any,
      ctx,
    )

    expect(events.filter((e) => e.type === 'error')).toHaveLength(0)
  })

  it('keeps the assistant error as the only terminal decision when result arrives later', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage({
      type: 'assistant',
      uuid: 'assistant-error-first',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        model: 'MiniMax-M3',
        stop_reason: 'error',
        content: [{ type: 'text', text: 'partial response' }],
      },
    } as any, ctx)
    await handleSDKMessage(executionErrorResult({
      terminal_reason: 'aborted_streaming',
      errors: ['A later SDK terminal error'],
    }), ctx)

    expect(events.filter((event) => event.type === 'error')).toHaveLength(1)
    expect(ctx.terminalLatch.current).toEqual({
      status: 'failed',
      failure: {
        kind: 'provider_error',
        message: '模型生成中断，请重试',
        detail: 'partial response',
      },
    })
  })
})

describe('SDK result contract', () => {
  it('rejects model success without Host-owned completion evidence', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))
    ctx.completionGate = new HostCompletionGate('design', '/tmp/ws')

    await handleSDKMessage(successResult(), ctx)

    expect(ctx.terminalLatch.current).toMatchObject({
      status: 'failed',
      failure: { kind: 'completion_incomplete' },
    })
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      data: expect.objectContaining({ scope: 'run' }),
    }))
  })

  it('treats API Error in successful result text as ordinary assistant content', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))

    await handleSDKMessage(successResult({
      result: 'The page explains how to recover from an API Error.',
    }), ctx)

    expect(events.filter((event) => event.type === 'error')).toHaveLength(0)
    expect(ctx.terminalLatch.current).toEqual({
      status: 'succeeded',
      summary: 'The page explains how to recover from an API Error.',
    })
  })

  it('treats success subtype with is_error=true as a provider failure', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))

    await handleSDKMessage(successResult({
      is_error: true,
      result: 'Provider rejected the request',
    }), ctx)

    expect(events.filter((event) => event.type === 'error')).toHaveLength(1)
    expect(ctx.terminalLatch.current).toMatchObject({
      status: 'failed',
      failure: {
        kind: 'provider_error',
        message: 'Provider rejected the request',
      },
    })
  })

  it('classifies api_error_status as an API failure', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))

    await handleSDKMessage(successResult({
      api_error_status: 503,
      result: '',
    }), ctx)

    expect(events.filter((event) => event.type === 'error')).toHaveLength(1)
    expect(ctx.terminalLatch.current).toEqual({
      status: 'failed',
      failure: {
        kind: 'api_error',
        message: '模型 API 请求失败（HTTP 503）',
      },
    })
  })

  it('awaits provider session persistence before processing the message', async () => {
    const events: SSEEvent[] = []
    let releasePersistence: (() => void) | undefined
    const persisted = new Promise<void>((resolve) => {
      releasePersistence = resolve
    })
    const onProviderSessionId = vi.fn(async () => persisted)
    const ctx = createCtx((event) => events.push(event), null, onProviderSessionId)

    const handling = handleSDKMessage(successResult({ session_id: 'provider-session-1' }), ctx)
    await Promise.resolve()

    expect(onProviderSessionId).toHaveBeenCalledWith('provider-session-1')
    expect(ctx.providerSessionId.current).toBe('provider-session-1')
    expect(ctx.terminalLatch.current).toBeNull()

    releasePersistence?.()
    await handling

    expect(ctx.terminalLatch.current).toMatchObject({ status: 'succeeded' })
  })
})

describe('provider terminal abort', () => {
  it.each(['aborted_streaming', 'aborted_tools'])('%s emits a terminal AGENT_FAILED event', async (terminalReason) => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage(executionErrorResult({ terminal_reason: terminalReason }), ctx)

    const errors = events.filter((e): e is Extract<SSEEvent, { type: 'error' }> => e.type === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0]?.data.error).toMatchObject({ code: 'AGENT_FAILED' })
  })

  it.each([
    ['superseded', 'aborted_streaming'],
    ['user', 'aborted_tools'],
    ['shutdown', 'aborted_streaming'],
  ] as const)('suppresses %s host interrupt projected as %s', async (interruptReason, terminalReason) => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e), interruptReason)

    await handleSDKMessage(executionErrorResult({
      terminal_reason: terminalReason,
      errors: ['Stream stopped by explicit host interrupt'],
    }), ctx)

    expect(events.filter((e) => e.type === 'error')).toHaveLength(0)
  })
})
