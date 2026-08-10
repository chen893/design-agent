import {
  CANVAS_LAYOUT,
  type CanvasFrame,
  type CanvasSection,
} from '@design-agent/shared'

export function layoutSectionAroundFrames(input: {
  sectionId: string
  sessionId: string
  title: string
  frames: readonly CanvasFrame[]
  now: number
  createdAt?: number
}): CanvasSection {
  if (input.frames.length === 0) {
    throw new Error('Canvas Section must contain at least one Frame')
  }

  const left = Math.min(...input.frames.map((frame) => frame.x))
  const top = Math.min(...input.frames.map((frame) => frame.y))
  const right = Math.max(...input.frames.map((frame) => frame.x + frame.width))
  const bottom = Math.max(...input.frames.map((frame) => frame.y + frame.height))

  return {
    sectionId: input.sectionId,
    sessionId: input.sessionId,
    title: input.title,
    x: left - CANVAS_LAYOUT.sectionSidePadding,
    y: top - CANVAS_LAYOUT.sectionHeaderSpace,
    width: right - left + CANVAS_LAYOUT.sectionSidePadding * 2,
    height: bottom - top + CANVAS_LAYOUT.sectionHeaderSpace
      + CANVAS_LAYOUT.sectionSidePadding,
    createdAt: input.createdAt ?? input.now,
    updatedAt: input.now,
  }
}
