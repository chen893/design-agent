import { describe, expect, it } from 'vitest'
import type { CanvasAttachment } from '../src/types.js'
import {
  createPromptTurnIntent,
  createSteerTurnIntent,
} from '../src/app/turn-intent.js'

const attachment: CanvasAttachment = {
  kind: 'canvas_frame',
  frameId: '00000000-0000-4000-8000-000000000001',
  snapshotRevision: 2,
}

describe('turn intent', () => {
  it('includes selected design resources in a design prompt', () => {
    expect(createPromptTurnIntent({
      text: '设计首页',
      skillId: 'skill-1',
      designLibraryId: 'library-1',
      canvasAttachments: [attachment],
    })).toEqual({
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: '设计首页',
        skillId: 'skill-1',
        designLibraryId: 'library-1',
        canvasAttachments: [attachment],
      },
    })
  })

  it('isolates skill authoring from design resources', () => {
    expect(createPromptTurnIntent({
      text: '创建一个设计 Skill',
      taskKind: 'skill_authoring',
      skillId: 'skill-1',
      designLibraryId: 'library-1',
      canvasAttachments: [attachment],
    })).toEqual({
      type: 'prompt',
      task: { kind: 'skill_authoring', prompt: '创建一个设计 Skill' },
    })
  })

  it('requires a design skill for design prompts', () => {
    expect(() => createPromptTurnIntent({
      text: '设计首页',
      canvasAttachments: [],
    })).toThrow('默认 Design Skill 尚未加载')
  })

  it('omits empty attachments from steer intents', () => {
    expect(createSteerTurnIntent('继续完善', [])).toEqual({
      type: 'steer',
      text: '继续完善',
    })
  })
})
