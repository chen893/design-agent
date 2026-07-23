import { describe, expect, it } from 'vitest'
import type { Part, SSEEvent } from '@design-agent/shared'
import { handleSDKMessage, type SdkMessageContext } from '../src/sdk-message-handler.js'

function createCtx(onEvent: (e: SSEEvent) => void): SdkMessageContext {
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
    streamAssistantUuid: { current: null },
    promptQueue: { enqueue: () => true, done: () => {}, noteResult: () => {} },
    projectDeviceType: { current: 'desktop' },
    turnSummary: { current: '' },
    claudeSessionId: { current: null },
  }
}

function textUpserts(events: SSEEvent[]): Part[] {
  return events
    .filter((e): e is Extract<SSEEvent, { type: 'part.upsert' }> => e.type === 'part.upsert')
    .map((e) => e.data.part)
    .filter((p) => p.type === 'text' || p.type === 'reasoning')
}

describe('stream + assistant message part dedupe', () => {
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
    // final upserts should update the same ids — not create a second pair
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
