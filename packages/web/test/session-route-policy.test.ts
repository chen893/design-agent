import { describe, expect, it } from 'vitest'
import { ApiError } from '../src/shared/api/client'
import {
  sessionRouteFailureAction,
  sessionRouteRetryDelay,
} from '../src/shared/hooks/useSessionRoute'

describe('session route failure policy', () => {
  it('clears only a route confirmed missing by the Server', () => {
    expect(sessionRouteFailureAction(new ApiError(404, 'missing'))).toBe('not_found')
    expect(sessionRouteFailureAction(new ApiError(500, 'restarting'))).toBe('retry')
    expect(sessionRouteFailureAction(new TypeError('network unavailable'))).toBe('retry')
  })

  it('uses bounded exponential retry delays', () => {
    expect([0, 1, 2, 3, 20].map(sessionRouteRetryDelay)).toEqual([
      1_000,
      2_000,
      4_000,
      8_000,
      10_000,
    ])
  })
})
