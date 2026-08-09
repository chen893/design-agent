export interface RuntimeEventSubscriber {
  notify(): void
  close(): void
}

/** In-memory wake-up channel for replayable SSE subscribers. */
export class RuntimeEventHub {
  private readonly subscribers = new Map<string, Set<RuntimeEventSubscriber>>()
  private closed = false

  subscribe(sessionId: string, subscriber: RuntimeEventSubscriber): () => void {
    if (this.closed) {
      subscriber.close()
      return () => {}
    }
    const sessionSubscribers = this.subscribers.get(sessionId) ?? new Set()
    sessionSubscribers.add(subscriber)
    this.subscribers.set(sessionId, sessionSubscribers)
    return () => {
      sessionSubscribers.delete(subscriber)
      if (sessionSubscribers.size === 0) this.subscribers.delete(sessionId)
    }
  }

  notify(sessionId: string): void {
    if (this.closed) return
    for (const subscriber of this.subscribers.get(sessionId) ?? []) {
      this.invoke(subscriber.notify, 'subscriber notification')
    }
  }

  closeAll(): void {
    if (this.closed) return
    this.closed = true
    const subscribers = [...this.subscribers.values()].flatMap((group) => [...group])
    this.subscribers.clear()
    for (const subscriber of subscribers) {
      this.invoke(subscriber.close, 'subscriber shutdown')
    }
  }

  private invoke(operation: () => void, label: string): void {
    try {
      operation()
    } catch (error) {
      console.warn(`[event-hub] ${label} failed:`, (error as Error).message)
    }
  }
}
