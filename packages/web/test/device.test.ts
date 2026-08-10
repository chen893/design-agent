import { describe, expect, it } from 'vitest'
import { frameKindFor, resolvePreviewSize, rotateSize } from '../src/device'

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

describe('preview viewport sizing', () => {
  it('resolves preset dimensions from the device table', () => {
    expect(resolvePreviewSize({ kind: 'preset', device: 'desktop' })).toMatchObject({
      w: 1280,
      h: 800,
    })
  })

  it('rounds and constrains custom dimensions', () => {
    expect(resolvePreviewSize({ kind: 'custom', w: 199.4, h: 2160.8 })).toEqual({
      w: 200,
      h: 2160,
    })
    expect(resolvePreviewSize({ kind: 'custom', w: 3840.6, h: 799.5 })).toEqual({
      w: 3840,
      h: 800,
    })
  })

  it('swaps viewport orientation without mutating the input', () => {
    const original = { w: 390, h: 844 }

    expect(rotateSize(original)).toEqual({ w: 844, h: 390 })
    expect(original).toEqual({ w: 390, h: 844 })
  })
})
