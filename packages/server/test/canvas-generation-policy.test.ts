import type {
  CanvasFrame,
  CanvasGenerationIntent,
  CanvasSection,
} from '@design-agent/shared'
import { describe, expect, it } from 'vitest'
import {
  evaluateCanvasGenerationIntent,
  normalizeCanvasGenerationIntent,
} from '../src/canvas-generation-policy'

const SESSION_ID = '00000000-0000-4000-8000-000000000010'
const FRAME_A_ID = '00000000-0000-4000-8000-00000000000a'
const FRAME_C_ID = '00000000-0000-4000-8000-00000000000c'
const SECTION_ID = '00000000-0000-4000-8000-000000000020'
const REVISION_A = 'a'.repeat(64)
const REVISION_C = 'c'.repeat(64)

describe('Canvas generation scope policy', () => {
  it('rejects an empty Section group before target layout', () => {
    expect(evaluateCanvasGenerationIntent({
      intent: {
        references: [],
        groups: [{ key: 'flow', title: '核心流程' }],
        outputs: [{
          key: 'home',
          logicalPageId: 'home',
          title: '首页',
        }],
      },
      frames: [],
      sections: [],
      attachments: [],
      userText: '设计首页',
    })).toEqual({
      status: 'rejected',
      reason: 'Every Canvas group must contain at least one output with the matching groupKey.',
    })
  })

  it('treats selection as neutral and forks only output bases', () => {
    const frames = [frame(FRAME_A_ID, 'A 页面', REVISION_A), frame(FRAME_C_ID, 'C 页面', REVISION_C)]
    const intent: CanvasGenerationIntent = {
      references: [{ frameId: FRAME_A_ID, snapshotRevision: REVISION_A }],
      outputs: [{
        key: 'c-variant',
        basedOn: { frameId: FRAME_C_ID, snapshotRevision: REVISION_C },
        logicalPageId: 'c-v2',
        title: 'C 页面修改稿',
      }],
    }

    expect(evaluateCanvasGenerationIntent({
      intent,
      frames,
      sections: [],
      attachments: frames.map((candidate) => ({
        kind: 'canvas_frame' as const,
        frameId: candidate.frameId,
        snapshotRevision: candidate.snapshotRevision,
      })),
      userText: '参考 A 页面修改 C 页面',
    })).toEqual({ status: 'accepted' })
  })

  it('normalizes an exact reference repeated as an output base', () => {
    const source = frame(FRAME_C_ID, 'C 页面', REVISION_C)
    const intent: CanvasGenerationIntent = {
      references: [{ frameId: FRAME_C_ID, snapshotRevision: REVISION_C }],
      outputs: [{
        key: 'c-variant',
        basedOn: { frameId: FRAME_C_ID, snapshotRevision: REVISION_C },
        logicalPageId: 'c',
        title: 'C 页面修改稿',
      }],
    }

    expect(normalizeCanvasGenerationIntent(intent)).toEqual({
      ...intent,
      references: [],
      outputs: [{ ...intent.outputs[0]!, logicalPageId: source.logicalPageId }],
    })
    expect(evaluateCanvasGenerationIntent({
      intent,
      frames: [source],
      sections: [],
      attachments: [{
        kind: 'canvas_frame',
        frameId: source.frameId,
        snapshotRevision: source.snapshotRevision,
      }],
      userText: '修改 C 页面',
    })).toEqual({ status: 'accepted' })
  })

  it('requires confirmation for an unselected and unnamed source', () => {
    const frames = [frame(FRAME_A_ID, 'A 页面', REVISION_A), frame(FRAME_C_ID, 'C 页面', REVISION_C)]
    const intent: CanvasGenerationIntent = {
      references: [{ frameId: FRAME_A_ID, snapshotRevision: REVISION_A }],
      outputs: [{
        key: 'c-variant',
        basedOn: { frameId: FRAME_C_ID, snapshotRevision: REVISION_C },
        logicalPageId: 'c',
        title: 'C 页面修改稿',
      }],
    }

    expect(evaluateCanvasGenerationIntent({
      intent,
      frames,
      sections: [],
      attachments: [{
        kind: 'canvas_frame',
        frameId: FRAME_A_ID,
        snapshotRevision: REVISION_A,
      }],
      userText: '参考这个页面再优化另一个页面',
    })).toMatchObject({ status: 'confirmation_required' })
  })

  it('does not resolve a named source when multiple Frames share the name', () => {
    const duplicateC = frame('00000000-0000-4000-8000-00000000000d', 'C 页面', 'd'.repeat(64))
    const intent: CanvasGenerationIntent = {
      references: [],
      outputs: [{
        key: 'c-variant',
        basedOn: { frameId: FRAME_C_ID, snapshotRevision: REVISION_C },
        logicalPageId: 'c',
        title: 'C 页面修改稿',
      }],
    }

    expect(evaluateCanvasGenerationIntent({
      intent,
      frames: [frame(FRAME_C_ID, 'C 页面', REVISION_C), duplicateC],
      sections: [],
      attachments: [],
      userText: '修改 C 页面',
    })).toMatchObject({ status: 'confirmation_required' })
  })

  it('requires a Section derivation to cover every frozen member exactly once', () => {
    const frames = [
      frame(FRAME_A_ID, 'A 页面', REVISION_A, SECTION_ID),
      frame(FRAME_C_ID, 'C 页面', REVISION_C, SECTION_ID),
    ]
    const section: CanvasSection = {
      sectionId: SECTION_ID,
      sessionId: SESSION_ID,
      title: '核心流程',
      x: 0,
      y: 0,
      width: 800,
      height: 800,
      createdAt: 1,
      updatedAt: 1,
    }
    const basedOnSection = {
      sectionId: SECTION_ID,
      members: frames.map((candidate) => ({
        frameId: candidate.frameId,
        snapshotRevision: candidate.snapshotRevision,
      })),
    }
    const intent: CanvasGenerationIntent = {
      references: [],
      groups: [{ key: 'redesign', title: '核心流程新版', basedOnSection }],
      outputs: [{
        key: 'a-variant',
        basedOn: basedOnSection.members[0],
        logicalPageId: 'a',
        title: 'A 新版',
        groupKey: 'redesign',
      }],
    }

    expect(evaluateCanvasGenerationIntent({
      intent,
      frames,
      sections: [section],
      attachments: [{ kind: 'canvas_section', ...basedOnSection }],
      userText: '整套重新设计',
    })).toMatchObject({ status: 'rejected' })
  })

  it('allows a selected Frame output to join its existing Section', () => {
    const source = frame(FRAME_C_ID, 'C 页面', REVISION_C, SECTION_ID)
    const section: CanvasSection = {
      sectionId: SECTION_ID,
      sessionId: SESSION_ID,
      title: '核心流程',
      x: 0,
      y: 0,
      width: 800,
      height: 800,
      createdAt: 1,
      updatedAt: 1,
    }

    expect(evaluateCanvasGenerationIntent({
      intent: {
        references: [],
        groups: [{ key: 'existing-flow', targetSectionId: SECTION_ID }],
        outputs: [{
          key: 'c-variant',
          basedOn: { frameId: source.frameId, snapshotRevision: source.snapshotRevision },
          logicalPageId: source.logicalPageId,
          title: 'C 页面夜间版',
          groupKey: 'existing-flow',
        }],
      },
      frames: [source],
      sections: [section],
      attachments: [{
        kind: 'canvas_frame',
        frameId: source.frameId,
        snapshotRevision: source.snapshotRevision,
        sectionId: SECTION_ID,
      }],
      userText: '修改当前页面，仍放在当前分组',
    })).toEqual({ status: 'accepted' })
  })

  it('rejects an unavailable target Section and conflicting Section group modes', () => {
    const source = frame(FRAME_C_ID, 'C 页面', REVISION_C, SECTION_ID)
    const basedOnSection = {
      sectionId: SECTION_ID,
      members: [{ frameId: source.frameId, snapshotRevision: source.snapshotRevision }],
    }
    const base = {
      frames: [source],
      sections: [],
      attachments: [{
        kind: 'canvas_frame' as const,
        frameId: source.frameId,
        snapshotRevision: source.snapshotRevision,
        sectionId: SECTION_ID,
      }],
      userText: '修改当前页面，仍放在当前分组',
    }

    expect(evaluateCanvasGenerationIntent({
      ...base,
      intent: {
        references: [],
        groups: [{ key: 'existing-flow', targetSectionId: SECTION_ID }],
        outputs: [{
          key: 'c-variant',
          basedOn: basedOnSection.members[0],
          logicalPageId: source.logicalPageId,
          title: 'C 页面夜间版',
          groupKey: 'existing-flow',
        }],
      },
    })).toMatchObject({ status: 'rejected' })

    expect(evaluateCanvasGenerationIntent({
      ...base,
      sections: [{
        sectionId: SECTION_ID,
        sessionId: SESSION_ID,
        title: '核心流程',
        x: 0,
        y: 0,
        width: 800,
        height: 800,
        createdAt: 1,
        updatedAt: 1,
      }],
      intent: {
        references: [],
        groups: [{
          key: 'existing-flow',
          title: '核心流程新版',
          targetSectionId: SECTION_ID,
          basedOnSection,
        }],
        outputs: [{
          key: 'c-variant',
          basedOn: basedOnSection.members[0],
          logicalPageId: source.logicalPageId,
          title: 'C 页面夜间版',
          groupKey: 'existing-flow',
        }],
      },
    })).toMatchObject({ status: 'rejected' })
  })

  it('rejects a Section declaration that replaces the selected member set with a subset', () => {
    const frames = [
      frame(FRAME_A_ID, 'A 页面', REVISION_A, SECTION_ID),
      frame(FRAME_C_ID, 'C 页面', REVISION_C, SECTION_ID),
    ]
    const section: CanvasSection = {
      sectionId: SECTION_ID,
      sessionId: SESSION_ID,
      title: '核心流程',
      x: 0,
      y: 0,
      width: 800,
      height: 800,
      createdAt: 1,
      updatedAt: 1,
    }
    const selectedSection = {
      sectionId: SECTION_ID,
      members: frames.map((candidate) => ({
        frameId: candidate.frameId,
        snapshotRevision: candidate.snapshotRevision,
      })),
    }
    const declaredSubset = {
      sectionId: SECTION_ID,
      members: [selectedSection.members[0]!],
    }

    expect(evaluateCanvasGenerationIntent({
      intent: {
        references: [],
        groups: [{ key: 'redesign', title: '核心流程新版', basedOnSection: declaredSubset }],
        outputs: [{
          key: 'a-variant',
          basedOn: declaredSubset.members[0],
          logicalPageId: 'a',
          title: 'A 新版',
          groupKey: 'redesign',
        }],
      },
      frames,
      sections: [section],
      attachments: [{ kind: 'canvas_section', ...selectedSection }],
      userText: '整套重新设计',
    })).toMatchObject({ status: 'rejected' })
  })

  it('rejects a Section snapshot that omits an unfinished member', () => {
    const done = frame(FRAME_A_ID, 'A 页面', REVISION_A, SECTION_ID)
    const pending: CanvasFrame = {
      frameId: FRAME_C_ID,
      sessionId: SESSION_ID,
      projectId: 'project',
      logicalPageId: 'c',
      sectionId: SECTION_ID,
      title: 'C 页面',
      path: 'project/pages/c.html',
      status: 'generating',
      x: 400,
      y: 0,
      width: 390,
      height: 844,
      createdAt: 1,
      updatedAt: 1,
    }
    const section: CanvasSection = {
      sectionId: SECTION_ID,
      sessionId: SESSION_ID,
      title: '核心流程',
      x: 0,
      y: 0,
      width: 800,
      height: 844,
      createdAt: 1,
      updatedAt: 1,
    }
    const partialSection = {
      sectionId: SECTION_ID,
      members: [{ frameId: done.frameId, snapshotRevision: done.snapshotRevision }],
    }

    expect(evaluateCanvasGenerationIntent({
      intent: {
        references: [],
        groups: [{ key: 'redesign', title: '核心流程新版', basedOnSection: partialSection }],
        outputs: [{
          key: 'a-variant',
          basedOn: partialSection.members[0],
          logicalPageId: 'a',
          title: 'A 新版',
          groupKey: 'redesign',
        }],
      },
      frames: [done, pending],
      sections: [section],
      attachments: [{ kind: 'canvas_section', ...partialSection }],
      userText: '整套重新设计',
    })).toMatchObject({ status: 'rejected' })
  })

  it('allows one batch to derive selected Frames from different isolated projects', () => {
    const frameA = frame(FRAME_A_ID, 'A 页面', REVISION_A)
    const frameC = {
      ...frame(FRAME_C_ID, 'C 页面', REVISION_C),
      projectId: 'another-project',
      path: 'another-project/pages/c.html',
    } satisfies Extract<CanvasFrame, { status: 'done' }>
    const frames = [frameA, frameC]

    expect(evaluateCanvasGenerationIntent({
      intent: {
        references: [],
        outputs: frames.map((candidate) => ({
          key: `${candidate.logicalPageId}-variant`,
          basedOn: {
            frameId: candidate.frameId,
            snapshotRevision: candidate.snapshotRevision,
          },
          logicalPageId: candidate.logicalPageId,
          title: `${candidate.title} 新版`,
        })),
      },
      frames,
      sections: [],
      attachments: frames.map((candidate) => ({
        kind: 'canvas_frame' as const,
        frameId: candidate.frameId,
        snapshotRevision: candidate.snapshotRevision,
      })),
      userText: '统一修改选中的页面',
    })).toEqual({ status: 'accepted' })
  })
})

function frame(
  frameId: string,
  title: string,
  snapshotRevision: string,
  sectionId?: string,
): Extract<CanvasFrame, { status: 'done' }> {
  return {
    frameId,
    sessionId: SESSION_ID,
    projectId: 'project',
    logicalPageId: title.slice(0, 1).toLowerCase(),
    ...(sectionId ? { sectionId } : {}),
    title,
    path: `project/pages/${title.slice(0, 1).toLowerCase()}.html`,
    status: 'done',
    snapshotRevision,
    contentUrl: `/content/${frameId}`,
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    createdAt: 1,
    updatedAt: 1,
  }
}
