import { describe, expect, it } from 'vitest'
import { createPromptQueue } from '../src/prompt-queue.js'

describe('PromptQueue', () => {
  it('yields one user message and keeps the SDK input stream open', async () => {
    const queue = createPromptQueue('hello')
    const iterator = queue[Symbol.asyncIterator]()

    const first = await iterator.next()
    expect(first.done).toBe(false)
    expect(first.value?.message.content).toEqual([{ type: 'text', text: 'hello' }])
    expect(queue.stats).toEqual({ delivered: true, closed: false })

    queue.noteResult()
    await expect(iterator.next()).resolves.toMatchObject({ done: true })
    expect(queue.closed).toBe(true)
  })

  it('closes immediately when the host interrupts the run', async () => {
    const queue = createPromptQueue('hello')
    const iterator = queue[Symbol.asyncIterator]()
    await iterator.next()

    queue.interrupt()

    await expect(iterator.next()).resolves.toMatchObject({ done: true })
    expect(queue.closed).toBe(true)
  })

  it('cannot be consumed by two SDK queries', async () => {
    const queue = createPromptQueue('hello')
    const first = queue[Symbol.asyncIterator]()
    await first.next()

    const second = queue[Symbol.asyncIterator]()
    await expect(second.next()).rejects.toThrow('PromptQueue can only be iterated once')
    queue.done()
  })
})
