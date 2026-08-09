import {
  CANVAS_LAYOUT,
  type CanvasFrame,
  type CanvasMutationCommand,
  type CanvasSection,
} from '@design-agent/shared'
import { describe, expect, it } from 'vitest'
import {
  CanvasOperationConflictError,
  planCanvasOperation,
} from '../src/canvas-operations'

const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const REVISION = 'a'.repeat(64)

describe('Canvas operation planner', () => {
  it('rejects stale object versions instead of overwriting a newer position', () => {
    const frame = doneFrame('00000000-0000-4000-8000-000000000010', 10)

    expect(() => plan({
      type: 'move',
      objects: [{ kind: 'frame', id: frame.frameId, updatedAt: 9, x: 100, y: 100 }],
    }, [frame])).toThrowError(CanvasOperationConflictError)
  })

  it.each(['duplicate', 'archive'] as const)(
    'rejects %s while a Frame is generating',
    (type) => {
      const frame: CanvasFrame = {
        ...frameBase('00000000-0000-4000-8000-000000000011', 10),
        status: 'generating',
      }
      const command: CanvasMutationCommand = {
        type,
        objects: [{ kind: 'frame', id: frame.frameId, updatedAt: frame.updatedAt }],
      }

      expect(() => plan(command, [frame])).toThrowError(CanvasOperationConflictError)
    },
  )

  it('rejects an ambiguous move containing a Section and one of its members', () => {
    const section = canvasSection('00000000-0000-4000-8000-000000000020')
    const frame = {
      ...doneFrame('00000000-0000-4000-8000-000000000012', 10),
      sectionId: section.sectionId,
    }

    expect(() => plan({
      type: 'move',
      objects: [
        { kind: 'section', id: section.sectionId, updatedAt: section.updatedAt, x: 80, y: 80 },
        { kind: 'frame', id: frame.frameId, updatedAt: frame.updatedAt, x: 120, y: 120 },
      ],
    }, [frame], [section])).toThrowError('移动分组时不能重复指定其成员 Frame')
  })

  it('recomputes the old Section when grouping some of its members elsewhere', () => {
    const oldSection = canvasSection('00000000-0000-4000-8000-000000000021')
    const frames = [
      sectionFrame('00000000-0000-4000-8000-000000000013', oldSection.sectionId, 0),
      sectionFrame('00000000-0000-4000-8000-000000000014', oldSection.sectionId, 200),
      sectionFrame('00000000-0000-4000-8000-000000000015', oldSection.sectionId, 400),
    ]
    const planned = plan({
      type: 'group',
      frames: frames.slice(0, 2).map((frame) => ({
        kind: 'frame',
        id: frame.frameId,
        updatedAt: frame.updatedAt,
      })),
    }, frames, [oldSection])

    const oldSectionAfter = planned.after.sections.find((item) => item.id === oldSection.sectionId)?.value
    expect(oldSectionAfter).toMatchObject({
      x: frames[2]!.x - CANVAS_LAYOUT.sectionSidePadding,
      width: frames[2]!.width + CANVAS_LAYOUT.sectionSidePadding * 2,
    })
    expect(planned.sectionIds).toHaveLength(1)
    expect(planned.sectionIds[0]).not.toBe(oldSection.sectionId)
  })
})

function plan(
  command: CanvasMutationCommand,
  frames: CanvasFrame[],
  sections: CanvasSection[] = [],
) {
  let nextId = 100
  return planCanvasOperation({
    sessionId: SESSION_ID,
    command,
    frames,
    sections,
    now: 20,
    createId: () => `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`,
    contentUrlFor: (frameId, path, revision) => `/frames/${frameId}/${revision}/${path}`,
  })
}

function frameBase(frameId: string, updatedAt: number) {
  return {
    frameId,
    sessionId: SESSION_ID,
    projectId: `project-${frameId}`,
    logicalPageId: frameId,
    title: frameId,
    path: `project-${frameId}/index.html`,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    createdAt: 1,
    updatedAt,
  }
}

function doneFrame(frameId: string, updatedAt: number): Extract<CanvasFrame, { status: 'done' }> {
  return {
    ...frameBase(frameId, updatedAt),
    status: 'done',
    snapshotRevision: REVISION,
    contentUrl: `/frames/${frameId}`,
  }
}

function sectionFrame(frameId: string, sectionId: string, x: number): CanvasFrame {
  return { ...doneFrame(frameId, 10), sectionId, x }
}

function canvasSection(sectionId: string): CanvasSection {
  return {
    sectionId,
    sessionId: SESSION_ID,
    title: 'Flow',
    x: -48,
    y: -64,
    width: 696,
    height: 212,
    createdAt: 1,
    updatedAt: 10,
  }
}
