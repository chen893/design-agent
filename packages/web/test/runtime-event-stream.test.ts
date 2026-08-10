import { describe, expect, it } from 'vitest'
import { runtimeReconnectDelay } from '../src/app/use-runtime-event-stream.js'

describe('runtime event reconnect delay', () => {
  it('uses exponential backoff capped at ten seconds', () => {
    expect([0, 1, 2, 3, 4, 8].map(runtimeReconnectDelay)).toEqual([
      1_000,
      2_000,
      4_000,
      8_000,
      10_000,
      10_000,
    ])
  })
})
