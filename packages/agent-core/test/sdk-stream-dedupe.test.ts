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
    promptQueue: { enqueue: () => {}, done: () => {} },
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
