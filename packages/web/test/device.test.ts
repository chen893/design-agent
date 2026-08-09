import { describe, expect, it } from 'vitest'
import { frameKindFor } from '../src/device'

describe('preview frame ownership', () => {
  it('uses a plain frame when the page owns its presentation shell', () => {
    expect(frameKindFor(
      { kind: 'preset', device: 'mobile' },
      'mobile',
      'none',
    )).toBe('plain')
  })

  it('uses the Host device shell for normal product screens', () => {
    expect(frameKindFor(
      { kind: 'preset', device: 'mobile' },
      'mobile',
      'host',
    )).toBe('phone')
  })
})
