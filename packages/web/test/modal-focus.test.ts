import { describe, expect, it } from 'vitest'
import { modalTabTargetIndex } from '../src/shared/ui/modalFocus.js'

describe('modal tab boundary', () => {
  it('wraps forwards and backwards at the boundary', () => {
    expect(modalTabTargetIndex(3, 4, false)).toBe(0)
    expect(modalTabTargetIndex(0, 4, true)).toBe(3)
  })

  it('enters the modal when focus starts outside it', () => {
    expect(modalTabTargetIndex(-1, 4, false)).toBe(0)
    expect(modalTabTargetIndex(-1, 4, true)).toBe(3)
  })

  it('does not move focus inside a non-boundary position', () => {
    expect(modalTabTargetIndex(1, 4, false)).toBeUndefined()
    expect(modalTabTargetIndex(2, 4, true)).toBeUndefined()
    expect(modalTabTargetIndex(-1, 0, false)).toBeUndefined()
  })
})
