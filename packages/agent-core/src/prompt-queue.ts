/**
 * 保持开启的 prompt 队列（替代一次性 AsyncIterable）。
 *
 * SDK query() 对 prompt iterable 调用 streamInput()：iterable 结束后会
 * transport.endInput() 关掉 stdin。因此必须在整次 run 结束前保持可 pull，
 * 并通过 enqueue() 注入 steer / 后续 turn。
 *
 * 关闭策略（避免「追加指令被静默丢弃」与「永远不结束」两端）：
 *   - 每成功交付一条 user 消息 → messagesSent++
 *   - 每条主 agent result → noteResult()；若已追平则 done()
 *   - 若仍有未结算的 steer（messagesSent > resultsSeen），给 CLI 短暂宽限
 *     再 done()，防止 priority:now 未拆出第二轮 result 时悬挂
 */

export type PromptQueueMessage = {
  type: 'user'
  message: {
    role: 'user'
    content: string | Array<{ type: 'text'; text: string }>
  }
  parent_tool_use_id: string | null
  priority?: 'now' | 'next' | 'later'
  shouldQuery?: boolean
}

/** 主 turn 结束后等待 follow-up turn 启动的宽限 */
const RESULT_IDLE_CLOSE_MS = 2_000

export class PromptQueue {
  private queue: PromptQueueMessage[] = []
  private readResolve: ((r: IteratorResult<PromptQueueMessage>) => void) | null = null
  private isDone = false
  private isInterrupted = false
  private started = false
  /** 已交付给 streamInput（含首条）的 user 消息数 */
  private messagesSent = 0
  /** 已见的主 agent result 数 */
  private resultsSeen = 0
  private idleCloseTimer: ReturnType<typeof setTimeout> | null = null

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
    if (this.isInterrupted) {
      return Promise.resolve({ done: true, value: undefined })
    }
    if (this.queue.length > 0) {
      return Promise.resolve({ done: false, value: this.queue.shift()! })
    }
    if (this.isDone) {
      return Promise.resolve({ done: true, value: undefined })
    }
    return new Promise((resolve) => {
      this.readResolve = resolve
    })
  }

  /**
   * 推入一条用户消息。已关闭时返回 false（调用方必须对用户报错，禁止假装成功）。
   */
  enqueue(message: PromptQueueMessage): boolean {
    if (this.isDone || this.isInterrupted) {
      return false
    }
    this.clearIdleClose()
    this.messagesSent += 1
    if (this.readResolve) {
      const resolve = this.readResolve
      this.readResolve = null
      resolve({ done: false, value: message })
    } else {
      this.queue.push(message)
    }
    return true
  }

  /** 主 agent result 到达：追平则关闭；仍有未结算 steer 则短暂宽限 */
  noteResult(): void {
    if (this.isDone || this.isInterrupted) return
    this.resultsSeen += 1
    this.clearIdleClose()
    if (this.resultsSeen >= this.messagesSent && this.queue.length === 0) {
      queueMicrotask(() => this.maybeClose())
      return
    }
    // steer 已写入 stdin，等 CLI 是否再开一轮；超时则收尾，避免悬挂
    this.idleCloseTimer = setTimeout(() => {
      this.idleCloseTimer = null
      if (!this.isDone && !this.isInterrupted) {
        console.log(
          `[prompt-queue] idle-close after result (sent=${this.messagesSent} results=${this.resultsSeen} queued=${this.queue.length})`,
        )
        this.done()
      }
    }, RESULT_IDLE_CLOSE_MS)
  }

  private maybeClose(): void {
    if (this.isDone || this.isInterrupted) return
    // 同 tick 内又 enqueue 了则不要关
    if (this.resultsSeen < this.messagesSent || this.queue.length > 0) return
    this.done()
  }

  private clearIdleClose(): void {
    if (!this.idleCloseTimer) return
    clearTimeout(this.idleCloseTimer)
    this.idleCloseTimer = null
  }

  /** 优雅关闭：已入队消息仍会被消费，然后 iterable 结束 */
  done(): void {
    if (this.isDone || this.isInterrupted) return
    this.clearIdleClose()
    this.isDone = true
    if (this.readResolve) {
      const resolve = this.readResolve
      this.readResolve = null
      resolve({ done: true, value: undefined })
    }
  }

  /** 立即中断：丢弃未消费消息，pull 立刻 done */
  interrupt(): void {
    this.isInterrupted = true
    this.clearIdleClose()
    this.queue.length = 0
    if (this.readResolve) {
      const resolve = this.readResolve
      this.readResolve = null
      resolve({ done: true, value: undefined })
    }
  }

  get closed(): boolean {
    return this.isDone || this.isInterrupted
  }

  /** 测试 / 诊断 */
  get stats() {
    return {
      messagesSent: this.messagesSent,
      resultsSeen: this.resultsSeen,
      queued: this.queue.length,
      closed: this.closed,
    }
  }
}

/** 首条用户消息（无 priority，正常开局） */
export function createPromptQueue(firstMessage: string): PromptQueue {
  const queue = new PromptQueue()
  queue.enqueue({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'text', text: firstMessage }],
    },
    parent_tool_use_id: null,
  })
  return queue
}

/** 运行中追加指令：priority now，尽快打断当前 turn */
export function createSteerUserMessage(text: string): PromptQueueMessage {
  return {
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'text', text }],
    },
    parent_tool_use_id: null,
    priority: 'now',
  }
}
