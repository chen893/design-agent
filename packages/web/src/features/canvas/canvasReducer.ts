import type {
  CanvasFrame,
  CanvasGenerationBatch,
  CanvasSection,
  RuntimeEvent,
} from '../../types'

export interface CanvasProjection {
  frames: CanvasFrame[]
  sections: CanvasSection[]
  generations: CanvasGenerationBatch[]
}

export type CanvasProjectionEvent = Extract<RuntimeEvent, {
  type:
    | 'canvas.frame.upsert'
    | 'canvas.frame.remove'
    | 'canvas.section.upsert'
    | 'canvas.section.remove'
    | 'canvas.generation.upsert'
}>

export function reduceCanvasProjection(
  projection: CanvasProjection,
  event: CanvasProjectionEvent,
): CanvasProjection {
  if (event.type === 'canvas.frame.upsert') {
    return { ...projection, frames: upsert(projection.frames, event.data.frame, 'frameId') }
  }
  if (event.type === 'canvas.frame.remove') {
    return {
      ...projection,
      frames: projection.frames.filter((frame) => frame.frameId !== event.data.frameId),
    }
  }
  if (event.type === 'canvas.section.upsert') {
    return { ...projection, sections: upsert(projection.sections, event.data.section, 'sectionId') }
  }
  if (event.type === 'canvas.section.remove') {
    return {
      ...projection,
      sections: projection.sections.filter((section) => section.sectionId !== event.data.sectionId),
    }
  }
  return {
    ...projection,
    generations: upsert(projection.generations, event.data.generation, 'generationId'),
  }
}

function upsert<T, K extends keyof T>(items: T[], nextItem: T, key: K): T[] {
  const index = items.findIndex((item) => item[key] === nextItem[key])
  if (index < 0) return [...items, nextItem]
  const next = [...items]
  next[index] = nextItem
  return next
}
