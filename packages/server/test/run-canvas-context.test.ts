import type {
  CanvasFrame,
  CanvasGenerationBatch,
  CanvasGenerationIntent,
} from '@design-agent/shared'
import { describe, expect, it } from 'vitest'
import { buildCanvasContext, buildCanvasScopeQuestion } from '../src/run-canvas-context'

const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const TURN_ID = '00000000-0000-4000-8000-000000000002'
const GENERATION_ID = '00000000-0000-4000-8000-000000000003'
const FRAME_A_ID = '00000000-0000-4000-8000-00000000000a'
const FRAME_B_ID = '00000000-0000-4000-8000-00000000000b'
const FRAME_C_ID = '00000000-0000-4000-8000-00000000000c'
const REVISION = 'a'.repeat(64)

describe('run Canvas context', () => {
  it('excludes archived Frames from the available context', () => {
    const context = parseCanvasContext(buildCanvasContext(
      generationBatch(),
      [doneFrame(FRAME_A_ID, 'Home'), archivedFrame(FRAME_B_ID, 'Archived')],
      [],
      [],
    ))

    expect(context.availableFrames).toEqual([
      expect.objectContaining({ frameId: FRAME_A_ID, title: 'Home', status: 'done' }),
    ])
  })

  it('marks incomplete generation targets as unavailable', () => {
    const batch = generationBatch({
      state: 'succeeded',
      targets: [
        generationTarget(FRAME_A_ID, 'home'),
        generationTarget(FRAME_C_ID, 'settings'),
      ],
    })
    const context = parseCanvasContext(buildCanvasContext(
      batch,
      [doneFrame(FRAME_A_ID, 'Home'), incompleteFrame(FRAME_C_ID, 'Settings')],
      [],
      [batch],
    ))

    expect(context.generationBatches).toEqual([
      expect.objectContaining({
        generationId: GENERATION_ID,
        isComplete: false,
        unavailableFrameIds: [FRAME_C_ID],
      }),
    ])
  })

  it('resolves Frame titles and output count in the scope question', () => {
    const intent: CanvasGenerationIntent = {
      references: [{ frameId: FRAME_A_ID, snapshotRevision: REVISION }],
      outputs: [
        {
          key: 'home-v2',
          basedOn: { frameId: FRAME_B_ID, snapshotRevision: REVISION },
          logicalPageId: 'home',
          title: 'Home V2',
        },
        { key: 'settings', logicalPageId: 'settings', title: 'Settings' },
      ],
    }

    expect(buildCanvasScopeQuestion([
      doneFrame(FRAME_A_ID, 'Reference'),
      doneFrame(FRAME_B_ID, 'Base'),
    ], intent)).toMatchObject({
      header: '确认生成范围',
      question: '参考：Reference；基于：Base；新增 2 个 Frame。是否继续？',
    })
  })
})

type CanvasContext = {
  availableFrames: Array<{ frameId: string, title: string, status: string }>
  generationBatches: Array<{
    generationId: string
    isComplete: boolean
    unavailableFrameIds?: string[]
  }>
}

function parseCanvasContext(value: string): CanvasContext {
  const json = value.slice(value.indexOf('\n') + 1, value.lastIndexOf('\n'))
  return JSON.parse(json) as CanvasContext
}

function generationBatch(
  overrides: Partial<CanvasGenerationBatch> = {},
): CanvasGenerationBatch {
  return {
    generationId: GENERATION_ID,
    sessionId: SESSION_ID,
    turnId: TURN_ID,
    canvasRevision: REVISION,
    state: 'accepted',
    attachments: [],
    createdAt: 1,
    ...overrides,
  }
}

function generationTarget(frameId: string, outputKey: string) {
  return {
    outputKey,
    frameId,
    projectId: 'project',
    path: `project/pages/${outputKey}.html`,
  }
}

function doneFrame(
  frameId: string,
  title: string,
): Extract<CanvasFrame, { status: 'done' }> {
  return {
    ...frameBase(frameId, title),
    status: 'done',
    path: `project/pages/${frameId}.html`,
    snapshotRevision: REVISION,
    contentUrl: `/content/${frameId}`,
  }
}

function incompleteFrame(
  frameId: string,
  title: string,
): Extract<CanvasFrame, { status: 'incomplete' }> {
  return {
    ...frameBase(frameId, title),
    status: 'incomplete',
  }
}

function archivedFrame(
  frameId: string,
  title: string,
): Extract<CanvasFrame, { status: 'archived' }> {
  return {
    ...frameBase(frameId, title),
    status: 'archived',
  }
}

function frameBase(frameId: string, title: string) {
  return {
    frameId,
    sessionId: SESSION_ID,
    projectId: 'project',
    logicalPageId: title.toLowerCase(),
    title,
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    createdAt: 1,
    updatedAt: 1,
  }
}
