import { describe, expect, it } from 'vitest'
import { mergeAssistantTextChunks } from '../src/features/chat/message/scrub'

describe('mergeAssistantTextChunks', () => {
  it('preserves token fragments and cumulative snapshots', () => {
    expect(mergeAssistantTextChunks(['Host', ' Contract', '清楚', '了'])).toBe('Host Contract清楚了')
    expect(mergeAssistantTextChunks(['Hello', 'Hello world'])).toBe('Hello world')
  })

  it('separates independent text and markdown blocks', () => {
    expect(mergeAssistantTextChunks(['Hello', 'world'])).toBe('Hello\n\nworld')
    expect(mergeAssistantTextChunks(['First paragraph', 'Second paragraph']))
      .toBe('First paragraph\n\nSecond paragraph')
    expect(mergeAssistantTextChunks(['# Heading', '- list item']))
      .toBe('# Heading\n\n- list item')
  })

  it('scrubs thinking tags without losing token whitespace', () => {
    expect(mergeAssistantTextChunks(['<think>Plan', ' next</think>'])).toBe('Plan next')
  })
})
