/**
 * Single-turn prompt stream.
 *
 * Claude Agent SDK shares stdin between streamed user input and permission
 * control responses. The iterable must stay open while the turn is active,
 * then close when the SDK result arrives or the host interrupts. Follow-up
 * messages are handled as successor queries.
 */

export type PromptQueueMessage = {
  type: 'user'
  message: {
    role: 'user'
    content: Array<{ type: 'text'; text: string }>
  }
  parent_tool_use_id: null
}

export class PromptQueue {
  private readonly firstMessage: PromptQueueMessage
  private readResolve: ((result: IteratorResult<PromptQueueMessage>) => void) | null = null
  private isDone = false
  private isInterrupted = false
  private started = false
  private delivered = false

  constructor(firstMessage: PromptQueueMessage) {
    this.firstMessage = firstMessage
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<PromptQueueMessage> {
    if (this.started) throw new Error('PromptQueue can only be iterated once')
    this.started = true
    while (true) {
      const result = await this.pull()
      if (result.done) return
      yield result.value
    }
  }

  private pull(): Promise<IteratorResult<PromptQueueMessage>> {
    if (this.isInterrupted || this.isDone) {
      return Promise.resolve({ done: true, value: undefined })
    }
    if (!this.delivered) {
      this.delivered = true
      return Promise.resolve({ done: false, value: this.firstMessage })
    }
    return new Promise((resolve) => {
      this.readResolve = resolve
    })
  }

  /** The model turn produced its terminal SDK result. */
  noteResult(): void {
    this.done()
  }

  done(): void {
    if (this.isDone || this.isInterrupted) return
    this.isDone = true
    if (this.readResolve) {
      const resolve = this.readResolve
      this.readResolve = null
      resolve({ done: true, value: undefined })
    }
  }

  interrupt(): void {
    if (this.isInterrupted) return
    this.isInterrupted = true
    if (this.readResolve) {
      const resolve = this.readResolve
      this.readResolve = null
      resolve({ done: true, value: undefined })
    }
  }

  get closed(): boolean {
    return this.isDone || this.isInterrupted
  }

  get stats() {
    return { delivered: this.delivered, closed: this.closed }
  }
}

export function createPromptQueue(firstMessage: string): PromptQueue {
  return new PromptQueue({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'text', text: firstMessage }],
    },
    parent_tool_use_id: null,
  })
}
