import type { CanvasAttachment, TurnIntent } from '../types.js'

export function createPromptTurnIntent({
  text,
  taskKind,
  skillId,
  designLibraryId,
  canvasAttachments,
}: {
  text: string
  taskKind?: 'skill_authoring'
  skillId?: string
  designLibraryId?: string
  canvasAttachments: CanvasAttachment[]
}): TurnIntent {
  if (taskKind === 'skill_authoring') {
    return {
      type: 'prompt',
      task: { kind: 'skill_authoring', prompt: text },
    }
  }
  if (!skillId) throw new Error('默认 Design Skill 尚未加载')
  return {
    type: 'prompt',
    task: {
      kind: 'design',
      prompt: text,
      skillId,
      ...(designLibraryId ? { designLibraryId } : {}),
      ...(canvasAttachments.length ? { canvasAttachments } : {}),
    },
  }
}

export function createSteerTurnIntent(
  text: string,
  canvasAttachments: CanvasAttachment[],
): TurnIntent {
  return {
    type: 'steer',
    text,
    ...(canvasAttachments.length ? { canvasAttachments } : {}),
  }
}
