import { describe, expect, it } from 'vitest'
import {
  canvasPanelRevealTarget,
  clampCanvasWidth,
  defaultCanvasWidth,
  maximumCanvasWidth,
} from '../src/app/use-workspace-layout.js'
import { resolveInitialColorScheme } from '../src/app/use-color-scheme.js'

describe('workspace layout policy', () => {
  it('reserves space for chat and the open sidebar', () => {
    expect(maximumCanvasWidth(1_200, true)).toBe(508)
    expect(maximumCanvasWidth(1_200, false)).toBe(780)
  })

  it('clamps canvas width to both product and viewport limits', () => {
    expect(clampCanvasWidth(100, 1_440, true)).toBe(320)
    expect(clampCanvasWidth(900, 1_440, true)).toBe(748)
    expect(clampCanvasWidth(900, 2_000, true)).toBe(840)
  })

  it('derives a responsive default without exceeding the available width', () => {
    expect(defaultCanvasWidth(1_440, true)).toBe(605)
    expect(defaultCanvasWidth(900, true)).toBe(320)
  })

  it('reveals a mobile Canvas only when a running task adds a frame', () => {
    expect(canvasPanelRevealTarget({
      frameCount: 2,
      previousFrameCount: 1,
      hadCanvasContent: true,
      isRunning: true,
      desktopLayout: false,
    })).toBe('mobile')
    expect(canvasPanelRevealTarget({
      frameCount: 2,
      previousFrameCount: 2,
      hadCanvasContent: true,
      isRunning: true,
      desktopLayout: false,
    })).toBeNull()
  })

  it('reveals a desktop Canvas only on the empty-to-content transition', () => {
    expect(canvasPanelRevealTarget({
      frameCount: 1,
      previousFrameCount: 0,
      hadCanvasContent: false,
      isRunning: false,
      desktopLayout: true,
    })).toBe('desktop')
    expect(canvasPanelRevealTarget({
      frameCount: 2,
      previousFrameCount: 1,
      hadCanvasContent: true,
      isRunning: true,
      desktopLayout: true,
    })).toBeNull()
  })
})

describe('color scheme policy', () => {
  it('prefers an explicit saved scheme over the system preference', () => {
    expect(resolveInitialColorScheme('light', true)).toBe('light')
    expect(resolveInitialColorScheme('dark', false)).toBe('dark')
  })

  it('falls back to the system preference for missing or invalid storage', () => {
    expect(resolveInitialColorScheme(null, true)).toBe('dark')
    expect(resolveInitialColorScheme('legacy', false)).toBe('light')
  })
})
