import { describe, expect, it } from 'vitest'
import { resolveImageRequestDefaults } from '../src/mcp-tools.js'

describe('image request defaults', () => {
  it('uses one normalized role for generation and result projection', () => {
    expect(resolveImageRequestDefaults(undefined, undefined)).toEqual({
      role: 'critical-hero',
      aspectRatio: '16:9',
    })
    expect(resolveImageRequestDefaults('supporting-content', undefined)).toEqual({
      role: 'supporting-content',
      aspectRatio: '1:1',
    })
    expect(resolveImageRequestDefaults(undefined, '3:2')).toEqual({
      role: 'critical-hero',
      aspectRatio: '3:2',
    })
  })
})
