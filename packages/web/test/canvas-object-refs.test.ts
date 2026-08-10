import { describe, expect, it } from 'vitest'
import type { CanvasFrame, CanvasSection } from '../src/types.js'
import { selectionObjectRefs } from '../src/features/canvas/canvas-object-refs.js'

const frame = (frameId: string, updatedAt: number, sectionId?: string): CanvasFrame => ({
  frameId,
  sessionId: 'session-1',
  generationId: 'generation-1',
  title: frameId,
  deviceType: 'desktop',
  status: 'done',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  sectionId,
  contentUrl: `/frames/${frameId}`,
  updatedAt,
})

const section = (sectionId: string): CanvasSection => ({
  sectionId,
  sessionId: 'session-1',
  title: sectionId,
  x: 0,
  y: 0,
  width: 200,
  height: 200,
  updatedAt: 3,
})

describe('canvas object refs', () => {
  it('does not include a selected frame twice through its selected section', () => {
    const refs = selectionObjectRefs(
      [frame('frame-1', 1, 'section-1'), frame('frame-2', 2)],
      [section('section-1')],
      new Set(['frame-1', 'frame-2']),
      new Set(['section-1']),
    )

    expect(refs).toEqual([
      { kind: 'frame', id: 'frame-2', updatedAt: 2 },
      { kind: 'section', id: 'section-1', updatedAt: 3 },
    ])
  })
})
