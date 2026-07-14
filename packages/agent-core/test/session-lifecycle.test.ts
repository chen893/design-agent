import { describe, expect, it } from 'vitest'
import {
  statusForEndedReason,
  isFailureEndedReason,
  isOccupancyWorking,
  type EndedReason,
  type SessionOccupancy,
} from '@design-agent/shared'

describe('session lifecycle helpers', () => {
  it('maps endedReason to durable status', () => {
    const cases: [EndedReason, string][] = [
      ['success', 'completed'],
      ['user_stop', 'idle'],
      ['shutdown', 'idle'],
      ['zombie_healed', 'idle'],
      ['watchdog', 'error'],
      ['api_error', 'error'],
      ['agent_error', 'error'],
      ['start_failed', 'error'],
    ]
    for (const [reason, status] of cases) {
      expect(statusForEndedReason(reason)).toBe(status)
    }
  })

  it('treats only hard failures as failure ended reasons', () => {
    expect(isFailureEndedReason('user_stop')).toBe(false)
    expect(isFailureEndedReason('shutdown')).toBe(false)
    expect(isFailureEndedReason('zombie_healed')).toBe(false)
    expect(isFailureEndedReason('success')).toBe(false)
    expect(isFailureEndedReason('watchdog')).toBe(true)
    expect(isFailureEndedReason('api_error')).toBe(true)
  })

  it('treats busy and retry as working occupancy', () => {
    const idle: SessionOccupancy = 'idle'
    const busy: SessionOccupancy = { type: 'busy' }
    const retry: SessionOccupancy = { type: 'retry', attempt: 1, message: 'retry' }
    expect(isOccupancyWorking(idle)).toBe(false)
    expect(isOccupancyWorking(undefined)).toBe(false)
    expect(isOccupancyWorking(busy)).toBe(true)
    expect(isOccupancyWorking(retry)).toBe(true)
  })
})
