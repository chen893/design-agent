import { describe, expect, it, vi } from 'vitest'
import { RuntimeEventHub } from '../src/event-hub'

describe('RuntimeEventHub', () => {
  it('closes every SSE subscriber and rejects late subscriptions during shutdown', () => {
    const hub = new RuntimeEventHub()
    const first = { notify: vi.fn(), close: vi.fn() }
    const second = { notify: vi.fn(), close: vi.fn() }
    hub.subscribe('session-1', first)
    hub.subscribe('session-2', second)

    hub.closeAll()
    hub.notify('session-1')
    const late = { notify: vi.fn(), close: vi.fn() }
    hub.subscribe('session-3', late)

    expect(first.close).toHaveBeenCalledOnce()
    expect(second.close).toHaveBeenCalledOnce()
    expect(first.notify).not.toHaveBeenCalled()
    expect(late.close).toHaveBeenCalledOnce()
  })
})
