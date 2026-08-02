import { describe, expect, it, vi } from 'vitest'
import type { Part, SSEEvent } from '@design-agent/shared'
import { handleSDKMessage, type SdkMessageContext } from '../src/sdk-message-handler.js'

function createCtx(
  onEvent: (e: SSEEvent) => void,
  interruptReason: 'user' | 'superseded' | 'shutdown' | null = null,
): SdkMessageContext {
  return {
    designSessionId: 's1',
    assistantMessageId: 'a1',
    onEvent,
    onClaudeSessionId: () => {},
    generatedFiles: new Map(),
    workspacePath: '/tmp/ws',
    toolUseMap: new Map(),
    toolPartIds: new Map(),
    toolInputMap: new Map(),
    streamPartIds: new Map(),
    reasoningStartedAt: new Map(),
    reportedToolErrorIds: new Set(),
    streamAssistantUuid: { current: null },
    promptQueue: { noteResult: () => {} },
    projectDeviceType: { current: 'desktop' },
    turnSummary: { current: '' },
    claudeSessionId: { current: null },
    getInterruptReason: () => interruptReason,
  }
}

function textUpserts(events: SSEEvent[]): Part[] {
  return events
    .filter((e): e is Extract<SSEEvent, { type: 'part.upsert' }> => e.type === 'part.upsert')
    .map((e) => e.data.part)
    .filter((p) => p.type === 'text' || p.type === 'reasoning')
}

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
    expect(ctx.streamPartIds.get(0)).toBe(thinkingId)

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

    expect(ctx.streamPartIds.get(0)).toBe(thinkingId)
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
    expect(ctx.streamPartIds.get(0)).toBe([...textUpsertIds][0])

    const deltas = events.filter((e) => e.type === 'part.delta')
    expect(deltas).toHaveLength(chunks.length)
    expect(deltas.every((e) => e.type === 'part.delta' && e.data.partId === [...textUpsertIds][0])).toBe(true)
  })

  it('content_block_start still replaces index mapping for the next assistant message', async () => {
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
    const firstId = ctx.streamPartIds.get(0)
    expect(firstId).toBeTruthy()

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
    const secondId = ctx.streamPartIds.get(0)
    expect(secondId).toBeTruthy()
    expect(secondId).not.toBe(firstId)

    await handleSDKMessage(
      {
        type: 'stream_event',
        uuid: 'msg-2-thrash',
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
    expect(ctx.streamPartIds.get(0)).toBe(secondId)
    const lastDelta = events.filter((e) => e.type === 'part.delta').at(-1)
    expect(lastDelta).toMatchObject({
      type: 'part.delta',
      data: { partId: secondId, delta: 'second' },
    })
  })
})

describe('stream + assistant message part dedupe', () => {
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
  it('emits AGENT_FAILED once and sets turn summary for retry', async () => {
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
    expect(ctx.turnSummary.current).toBe('模型生成中断，请重试')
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
})

describe('provider terminal abort', () => {
  it.each(['aborted_streaming', 'aborted_tools'])('%s emits a terminal AGENT_FAILED event', async (terminalReason) => {
    const events: SSEEvent[] = []
    const ctx = createCtx((e) => events.push(e))

    await handleSDKMessage(
      {
        type: 'result',
        subtype: 'error_during_execution',
        terminal_reason: terminalReason,
        result: 'provider stopped before completing the turn',
        errors: [],
        session_id: 'c1',
      } as any,
      ctx,
    )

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

    await handleSDKMessage(
      {
        type: 'result',
        subtype: 'error_during_execution',
        terminal_reason: terminalReason,
        result: 'stream stopped by explicit host interrupt',
        errors: [],
        session_id: 'c1',
      } as any,
      ctx,
    )

    expect(events.filter((e) => e.type === 'error')).toHaveLength(0)
  })
})
