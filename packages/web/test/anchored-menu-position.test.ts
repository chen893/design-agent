import { describe, expect, it } from 'vitest'
import { anchoredMenuPosition } from '../src/features/chat/use-anchored-menu-position.js'

describe('anchored menu position', () => {
  it('places the menu above the trigger with the shared gap', () => {
    expect(anchoredMenuPosition({ left: 48, top: 700 }, 900)).toEqual({
      bottom: 208,
      left: 48,
    })
  })
})
