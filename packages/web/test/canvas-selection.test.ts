import type { CanvasFrame, CanvasSection } from '../src/types.js'
import {
  canvasSelectionItems,
  selectedCanvasAttachments,
} from '../src/app/canvas-selection.js'
import { describe, expect, it } from 'vitest'

const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const SECTION_ID = '00000000-0000-4000-8000-000000000002'
const GENERATION_ID = '00000000-0000-4000-8000-000000000003'
const FRAME_A_ID = '00000000-0000-4000-8000-00000000000a'
const FRAME_B_ID = '00000000-0000-4000-8000-00000000000b'
const REVISION_A = 'a'.repeat(64)
const REVISION_B = 'b'.repeat(64)

describe('Canvas selection', () => {
  it('represents a complete selected Section once and suppresses its selected members', () => {
    const frames = [
      doneFrame(FRAME_A_ID, 'Home', REVISION_A, SECTION_ID),
      doneFrame(FRAME_B_ID, 'Settings', REVISION_B, SECTION_ID),
    ]

    expect(selectedCanvasAttachments(
      frames,
      [canvasSection()],
      new Set([FRAME_A_ID]),
      new Set([SECTION_ID]),
    )).toEqual([{
      kind: 'canvas_section',
      sectionId: SECTION_ID,
      members: [
        { frameId: FRAME_A_ID, snapshotRevision: REVISION_A },
        { frameId: FRAME_B_ID, snapshotRevision: REVISION_B },
      ],
    }])
  })

  it('omits a selected Section until all available members are complete', () => {
    const frames = [
      doneFrame(FRAME_A_ID, 'Home', REVISION_A, SECTION_ID),
      generatingFrame(FRAME_B_ID, 'Settings', SECTION_ID),
    ]

    expect(selectedCanvasAttachments(
      frames,
      [canvasSection()],
      new Set(),
      new Set([SECTION_ID]),
    )).toEqual([])
  })

  it('attaches completed and actively generating standalone Frames', () => {
    const frames = [
      doneFrame(FRAME_A_ID, 'Home', REVISION_A),
      generatingFrame(FRAME_B_ID, 'Settings'),
    ]

    expect(selectedCanvasAttachments(
      frames,
      [],
      new Set([FRAME_A_ID, FRAME_B_ID]),
      new Set(),
    )).toEqual([
      { kind: 'canvas_frame', frameId: FRAME_A_ID, snapshotRevision: REVISION_A },
      {
        kind: 'canvas_frame',
        frameId: FRAME_B_ID,
        producingGenerationId: GENERATION_ID,
      },
    ])
  })

  it('resolves attachment labels for the chat composer', () => {
    const frames = [doneFrame(FRAME_A_ID, 'Home', REVISION_A, SECTION_ID)]
    const sections = [canvasSection()]
    const attachments = selectedCanvasAttachments(
      frames,
      sections,
      new Set(),
      new Set([SECTION_ID]),
    )

    expect(canvasSelectionItems(attachments, frames, sections)).toEqual([
      { kind: 'section', id: SECTION_ID, title: 'Onboarding' },
    ])
  })
})

function canvasSection(): CanvasSection {
  return {
    sectionId: SECTION_ID,
    sessionId: SESSION_ID,
    title: 'Onboarding',
    x: 0,
    y: 0,
    width: 1_000,
    height: 1_000,
    createdAt: 1,
    updatedAt: 1,
  }
}

function doneFrame(
  frameId: string,
  title: string,
  snapshotRevision: string,
  sectionId?: string,
): Extract<CanvasFrame, { status: 'done' }> {
  return {
    ...frameBase(frameId, title, sectionId),
    status: 'done',
    path: `project/pages/${frameId}.html`,
    snapshotRevision,
    contentUrl: `/content/${frameId}`,
  }
}

function generatingFrame(
  frameId: string,
  title: string,
  sectionId?: string,
): Extract<CanvasFrame, { status: 'generating' }> {
  return {
    ...frameBase(frameId, title, sectionId),
    status: 'generating',
    generationId: GENERATION_ID,
  }
}

function frameBase(frameId: string, title: string, sectionId?: string) {
  return {
    frameId,
    sessionId: SESSION_ID,
    projectId: 'project',
    logicalPageId: title.toLowerCase(),
    title,
    ...(sectionId ? { sectionId } : {}),
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    createdAt: 1,
    updatedAt: 1,
  }
}
