/** Tracks in-process mutating MCP handlers for one SDK run. */
export class McpOperationLatch {
  private accepting = true
  private readonly abortController = new AbortController()
  private active = 0
  private drainPromise: Promise<void> | null = null
  private resolveDrain: (() => void) | null = null

  get signal(): AbortSignal {
    return this.abortController.signal
  }

  async run<T>(operation: () => T | Promise<T>): Promise<T> {
    if (!this.accepting) throw new Error('run is terminating; mutating MCP operation rejected')
    this.active += 1
    try {
      return await operation()
    } finally {
      this.active -= 1
      if (this.active === 0) this.resolveDrain?.()
    }
  }

  async drain(): Promise<void> {
    this.accepting = false
    if (this.active === 0) return
    this.drainPromise ??= new Promise<void>((resolve) => { this.resolveDrain = resolve })
    await this.drainPromise
  }

  async terminate(timeoutMs: number): Promise<void> {
    this.accepting = false
    this.abortController.abort()
    if (this.active === 0) return
    this.drainPromise ??= new Promise<void>((resolve) => { this.resolveDrain = resolve })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.drainPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Mutating MCP operations did not finish within ${timeoutMs}ms after abort`)),
            timeoutMs,
          )
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
