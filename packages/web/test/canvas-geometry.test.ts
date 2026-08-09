import type { CanvasFrame } from '../src/types'
import { describe, expect, it } from 'vitest'
import {
  boundsForRects,
  frameVersionLabels,
  intersects,
  latestFrameBatch,
  rectFromPoints,
} from '../src/features/canvas/canvasGeometry'

const REVISION = 'a'.repeat(64)

describe('Canvas geometry', () => {
  it('normalizes reverse marquee drags and selects intersecting Frames', () => {
    const marquee = rectFromPoints({ x: 400, y: 300 }, { x: 100, y: 50 })
    expect(marquee).toEqual({ x: 100, y: 50, width: 300, height: 250 })
    expect(intersects(marquee, { x: 390, y: 290, width: 40, height: 40 })).toBe(true)
    expect(intersects(marquee, { x: 500, y: 500, width: 40, height: 40 })).toBe(false)
  })

  it('computes bounds across negative and positive Canvas coordinates', () => {
    expect(boundsForRects([
      { x: -200, y: 40, width: 100, height: 80 },
      { x: 300, y: -60, width: 150, height: 200 },
    ])).toEqual({ x: -200, y: -60, width: 650, height: 200 })
  })

  it('focuses the latest generation batch and labels a lineage in creation order', () => {
    const root = doneFrame('00000000-0000-4000-8000-000000000001', 10)
    const child = doneFrame('00000000-0000-4000-8000-000000000002', 20, root.frameId)
    const sibling = doneFrame('00000000-0000-4000-8000-000000000003', 30, root.frameId)
    const unrelated = {
      ...doneFrame('00000000-0000-4000-8000-000000000004', 40),
      generationId: '00000000-0000-4000-8000-000000000099',
    }
    const relatedLatest = {
      ...doneFrame('00000000-0000-4000-8000-000000000005', 40),
      generationId: unrelated.generationId,
    }
    const frames = [sibling, root, unrelated, child, relatedLatest]

    expect(latestFrameBatch(frames).map((frame) => frame.frameId)).toEqual([
      unrelated.frameId,
      relatedLatest.frameId,
    ])
    const labels = frameVersionLabels(frames)
    expect(labels.get(root.frameId)).toBe('V1')
    expect(labels.get(child.frameId)).toBe('V2')
    expect(labels.get(sibling.frameId)).toBe('V3')
    expect(labels.get(unrelated.frameId)).toBe('V1')
    expect(labels.get(relatedLatest.frameId)).toBe('V1')

    const archivedRoot: CanvasFrame = { ...root, status: 'archived' }
    const labelsWithArchivedRoot = frameVersionLabels([archivedRoot, child, sibling])
    expect(labelsWithArchivedRoot.get(child.frameId)).toBe('V2')
    expect(labelsWithArchivedRoot.get(sibling.frameId)).toBe('V3')
  })
})

function doneFrame(frameId: string, createdAt: number, parentFrameId?: string): CanvasFrame {
  return {
    frameId,
    sessionId: '00000000-0000-4000-8000-000000000010',
    projectId: `project-${frameId}`,
    logicalPageId: frameId,
    ...(parentFrameId ? { parentFrameId } : {}),
    title: frameId,
    path: `project-${frameId}/index.html`,
    status: 'done',
    snapshotRevision: REVISION,
    contentUrl: `/frames/${frameId}`,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    createdAt,
    updatedAt: createdAt,
  }
}
