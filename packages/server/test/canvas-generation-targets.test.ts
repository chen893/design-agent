import type {
  CanvasFrame,
  CanvasGenerationIntent,
  CanvasSection,
} from '@design-agent/shared'
import { describe, expect, it } from 'vitest'
import { planCanvasGenerationTargets } from '../src/canvas-generation-targets'

const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const GENERATION_ID = '00000000-0000-4000-8000-000000000002'
const SOURCE_SECTION_ID = '00000000-0000-4000-8000-000000000003'
const REVISION_A = 'a'.repeat(64)
const REVISION_B = 'b'.repeat(64)

describe('Canvas generation target layout', () => {
  it('derives a Section from its member bounds and preserves source-relative layout', () => {
    const sourceSection: CanvasSection = {
      sectionId: SOURCE_SECTION_ID,
      sessionId: SESSION_ID,
      title: '原流程',
      x: 100,
      y: 200,
      width: 1_300,
      height: 1_100,
      createdAt: 1,
      updatedAt: 1,
    }
    const sources = [
      doneFrame('00000000-0000-4000-8000-00000000000a', 'a', 180, 300, 390, 844, REVISION_A),
      doneFrame('00000000-0000-4000-8000-00000000000b', 'b', 700, 420, 768, 1_024, REVISION_B),
    ]
    const intent: CanvasGenerationIntent = {
      references: [],
      groups: [{
        key: 'flow-v2',
        title: '新流程',
        basedOnSection: {
          sectionId: SOURCE_SECTION_ID,
          members: sources.map((frame) => ({
            frameId: frame.frameId,
            snapshotRevision: frame.snapshotRevision,
          })),
        },
      }],
      outputs: sources.map((frame) => ({
        key: `${frame.logicalPageId}-v2`,
        logicalPageId: frame.logicalPageId,
        title: `${frame.title} V2`,
        groupKey: 'flow-v2',
        basedOn: { frameId: frame.frameId, snapshotRevision: frame.snapshotRevision },
      })),
    }

    const planned = planCanvasGenerationTargets({
      generationId: GENERATION_ID,
      sessionId: SESSION_ID,
      intent,
      existingFrames: sources,
      existingSections: [sourceSection],
      now: 2,
      createId: sequentialUuid(),
    })

    expect(planned.sections).toHaveLength(1)
    const section = planned.sections[0]!
    expect(planned.frames).toHaveLength(2)
    expect(planned.frames[1]!.x - planned.frames[0]!.x).toBe(sources[1]!.x - sources[0]!.x)
    expect(planned.frames[1]!.y - planned.frames[0]!.y).toBe(sources[1]!.y - sources[0]!.y)
    for (const frame of planned.frames) {
      expect(frame.sectionId).toBe(section.sectionId)
      expect(frame.x).toBeGreaterThan(section.x)
      expect(frame.y).toBeGreaterThan(section.y)
      expect(frame.x + frame.width).toBeLessThan(section.x + section.width)
      expect(frame.y + frame.height).toBeLessThan(section.y + section.height)
    }
    expect(section.width).not.toBe(1_440)
    expect(section.height).not.toBe(900)
  })

  it('places a multi-Frame derivation beyond existing content without overlapping outputs', () => {
    const sources = [
      doneFrame('00000000-0000-4000-8000-00000000000a', 'a', 0, 0, 390, 844, REVISION_A),
      doneFrame('00000000-0000-4000-8000-00000000000b', 'b', 454, 120, 768, 1_024, REVISION_B),
    ]
    const intent: CanvasGenerationIntent = {
      references: [],
      outputs: sources.map((frame) => ({
        key: `${frame.logicalPageId}-v2`,
        logicalPageId: frame.logicalPageId,
        title: `${frame.title} V2`,
        basedOn: { frameId: frame.frameId, snapshotRevision: frame.snapshotRevision },
      })),
    }

    const planned = planCanvasGenerationTargets({
      generationId: GENERATION_ID,
      sessionId: SESSION_ID,
      intent,
      existingFrames: sources,
      existingSections: [],
      now: 2,
      createId: sequentialUuid(),
    })

    const existingRight = Math.max(...sources.map((frame) => frame.x + frame.width))
    expect(Math.min(...planned.frames.map((frame) => frame.x))).toBeGreaterThan(existingRight)
    expect(overlaps(planned.frames[0]!, planned.frames[1]!)).toBe(false)
  })

  it('adds an output to an existing Section without moving its current members', () => {
    const source = doneFrame(
      '00000000-0000-4000-8000-00000000000a',
      'a',
      180,
      300,
      390,
      844,
      REVISION_A,
    )
    const existingSection: CanvasSection = {
      sectionId: SOURCE_SECTION_ID,
      sessionId: SESSION_ID,
      title: '原流程',
      x: 100,
      y: 200,
      width: 550,
      height: 1_050,
      createdAt: 1,
      updatedAt: 1,
    }
    const originalSource = { ...source }
    const planned = planCanvasGenerationTargets({
      generationId: GENERATION_ID,
      sessionId: SESSION_ID,
      intent: {
        references: [],
        groups: [{ key: 'existing-flow', targetSectionId: SOURCE_SECTION_ID }],
        outputs: [{
          key: 'a-night',
          logicalPageId: source.logicalPageId,
          title: 'A Night',
          groupKey: 'existing-flow',
          basedOn: { frameId: source.frameId, snapshotRevision: source.snapshotRevision },
        }],
      },
      existingFrames: [source],
      existingSections: [existingSection],
      now: 2,
      createId: sequentialUuid(),
    })

    expect(source).toEqual(originalSource)
    expect(planned.sections).toHaveLength(1)
    expect(planned.sections[0]).toMatchObject({
      sectionId: SOURCE_SECTION_ID,
      title: existingSection.title,
      createdAt: existingSection.createdAt,
      updatedAt: 2,
    })
    expect(planned.frames[0]).toMatchObject({
      sectionId: SOURCE_SECTION_ID,
      parentFrameId: source.frameId,
    })
    expect(planned.frames[0]!.x).toBeGreaterThan(source.x + source.width)
    expect(planned.sections[0]!.width).toBeGreaterThan(existingSection.width)
    expect(planned.sections[0]!.x).toBe(existingSection.x)
    expect(planned.sections[0]!.y).toBe(existingSection.y)
  })

  it('lays out a large new page set as a readable grid instead of one shrinking row', () => {
    const outputs = Array.from({ length: 9 }, (_, index) => ({
      key: `page-${index + 1}`,
      logicalPageId: `page-${index + 1}`,
      title: `Page ${index + 1}`,
      deviceType: 'desktop' as const,
    }))

    const planned = planCanvasGenerationTargets({
      generationId: GENERATION_ID,
      sessionId: SESSION_ID,
      intent: { references: [], outputs },
      existingFrames: [],
      existingSections: [],
      now: 2,
      createId: sequentialUuid(),
    })

    expect(new Set(planned.frames.map((frame) => frame.x))).toHaveLength(3)
    expect(new Set(planned.frames.map((frame) => frame.y))).toHaveLength(3)
    for (const [index, frame] of planned.frames.entries()) {
      for (const other of planned.frames.slice(index + 1)) {
        expect(overlaps(frame, other)).toBe(false)
      }
    }
  })
})

function doneFrame(
  frameId: string,
  logicalPageId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  snapshotRevision: string,
): Extract<CanvasFrame, { status: 'done' }> {
  return {
    frameId,
    sessionId: SESSION_ID,
    projectId: 'source',
    logicalPageId,
    sectionId: SOURCE_SECTION_ID,
    title: logicalPageId.toUpperCase(),
    path: `source/pages/${logicalPageId}.html`,
    status: 'done',
    snapshotRevision,
    contentUrl: `/content/${frameId}`,
    deviceType: width < 500 ? 'mobile' : 'tablet',
    previewFrame: 'host',
    x,
    y,
    width,
    height,
    createdAt: 1,
    updatedAt: 1,
  }
}

function sequentialUuid(): () => string {
  let value = 100
  return () => `00000000-0000-4000-8000-${String(value++).padStart(12, '0')}`
}

function overlaps(left: CanvasFrame, right: CanvasFrame): boolean {
  return left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y
}
