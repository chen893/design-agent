import type { CanvasFrame, CanvasSection } from '../../types'

export interface CanvasRect {
  x: number
  y: number
  width: number
  height: number
}

export function frameRect(frame: CanvasFrame): CanvasRect {
  return { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
}

export function sectionRect(section: CanvasSection): CanvasRect {
  return { x: section.x, y: section.y, width: section.width, height: section.height }
}

export function rectFromPoints(
  start: { x: number; y: number },
  end: { x: number; y: number },
): CanvasRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}

export function intersects(left: CanvasRect, right: CanvasRect): boolean {
  return left.x <= right.x + right.width
    && left.x + left.width >= right.x
    && left.y <= right.y + right.height
    && left.y + left.height >= right.y
}

export function boundsForRects(rects: readonly CanvasRect[]): CanvasRect | null {
  if (rects.length === 0) return null
  const left = Math.min(...rects.map((rect) => rect.x))
  const top = Math.min(...rects.map((rect) => rect.y))
  const right = Math.max(...rects.map((rect) => rect.x + rect.width))
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function canvasContentBounds(
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
): CanvasRect | null {
  return boundsForRects([
    ...frames.map(frameRect),
    ...sections.map(sectionRect),
  ])
}

export function selectionBounds(
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
  selectedFrameIds: ReadonlySet<string>,
  selectedSectionIds: ReadonlySet<string>,
): CanvasRect | null {
  return boundsForRects([
    ...frames.filter((frame) => selectedFrameIds.has(frame.frameId)).map(frameRect),
    ...sections.filter((section) => selectedSectionIds.has(section.sectionId)).map(sectionRect),
  ])
}

export function latestFrameBatch(frames: readonly CanvasFrame[]): CanvasFrame[] {
  if (frames.length === 0) return []
  const newest = frames.reduce((latest, frame) => (
    frame.createdAt > latest.createdAt ? frame : latest
  ))
  return newest.generationId
    ? frames.filter((frame) => frame.generationId === newest.generationId)
    : [newest]
}

export function frameVersionLabels(frames: readonly CanvasFrame[]): Map<string, string> {
  const byId = new Map(frames.map((frame) => [frame.frameId, frame]))
  const rootFor = (frame: CanvasFrame): string => {
    const visited = new Set<string>()
    let current = frame
    while (current.parentFrameId && !visited.has(current.frameId)) {
      visited.add(current.frameId)
      const parent = byId.get(current.parentFrameId)
      if (!parent) break
      current = parent
    }
    return current.frameId
  }
  const byRoot = new Map<string, CanvasFrame[]>()
  for (const frame of frames) {
    const root = rootFor(frame)
    const lineage = byRoot.get(root) ?? []
    lineage.push(frame)
    byRoot.set(root, lineage)
  }
  const labels = new Map<string, string>()
  for (const lineage of byRoot.values()) {
    lineage.sort((left, right) => (
      left.createdAt - right.createdAt || left.frameId.localeCompare(right.frameId)
    ))
    lineage.forEach((frame, index) => labels.set(frame.frameId, `V${index + 1}`))
  }
  return labels
}
