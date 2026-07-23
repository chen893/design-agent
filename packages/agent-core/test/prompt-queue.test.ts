import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PromptQueue,
  createPromptQueue,
  createSteerUserMessage,
} from '../src/prompt-queue.js'

describe('PromptQueue', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('createPromptQueue yields the first user message with content blocks', async () => {
    const q = createPromptQueue('hello')
    const iter = q[Symbol.asyncIterator]()
    const first = await iter.next()
    expect(first.done).toBe(false)
    expect(first.value?.message.content).toEqual([{ type: 'text', text: 'hello' }])
    expect(q.stats.messagesSent).toBe(1)
  })

  it('rejects enqueue after done (no silent success)', async () => {
    const q = createPromptQueue('first')
    const consumed: string[] = []
    const run = (async () => {
      for await (const m of q) {
        const c = m.message.content
        const text = typeof c === 'string' ? c : c[0]?.text
        consumed.push(text || '')
        q.noteResult()
      }
    })()
    await new Promise((r) => setTimeout(r, 10))
    // wait microtask close from noteResult
    await new Promise((r) => setTimeout(r, 20))
    await run
    expect(consumed).toEqual(['first'])
    expect(q.enqueue(createSteerUserMessage('too late'))).toBe(false)
    expect(q.stats.closed).toBe(true)
  })

  it('keeps queue open when steer arrives before result catches up', async () => {
    const q = createPromptQueue('first')
    const texts: string[] = []
    let sawFirst!: () => void
    const firstSeen = new Promise<void>((r) => { sawFirst = r })
    const run = (async () => {
      for await (const m of q) {
        const c = m.message.content
        texts.push(typeof c === 'string' ? c : (c[0]?.text || ''))
        if (texts.length === 1) sawFirst()
      }
    })()

    await firstSeen
    expect(texts).toEqual(['first'])

    expect(q.enqueue(createSteerUserMessage('steer'))).toBe(true)
    // 等 steer 被 pull 出来
    await vi.waitFor(() => {
      expect(texts).toEqual(['first', 'steer'])
    })
    expect(createSteerUserMessage('x').priority).toBe('now')

    // first result — still one steer unsettled → do not close yet
    q.noteResult()
    await Promise.resolve()
    expect(q.stats.closed).toBe(false)

    // second result catches up → close on microtask
    q.noteResult()
    await Promise.resolve()
    expect(q.stats.closed).toBe(true)

    await run
  })

  it('idle-closes after result when steer never produces a second result', async () => {
    vi.useFakeTimers()
    const q = createPromptQueue('first')
    const run = (async () => {
      for await (const _ of q) {
        /* drain */
      }
    })()

    await Promise.resolve()
    expect(q.enqueue(createSteerUserMessage('steer'))).toBe(true)
    await Promise.resolve()

    q.noteResult() // sent=2 results=1 → schedule idle close
    expect(q.stats.closed).toBe(false)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(q.stats.closed).toBe(true)
    await run
  })
})
