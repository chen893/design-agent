import { describe, expect, it } from 'vitest'
import { shouldSupersedeActiveTurn } from '../src/turn-scheduling-policy'

const FRAME_ID = '00000000-0000-4000-8000-000000000001'
const GENERATION_ID = '00000000-0000-4000-8000-000000000002'
const REVISION = 'a'.repeat(64)

describe('turn scheduling policy', () => {
  it('supersedes the active run for an ordinary steer', () => {
    expect(shouldSupersedeActiveTurn({ type: 'steer', text: 'Use a denser layout' })).toBe(true)
    expect(shouldSupersedeActiveTurn({
      type: 'steer',
      text: 'Refine the selected snapshot',
      canvasAttachments: [{
        kind: 'canvas_frame',
        frameId: FRAME_ID,
        snapshotRevision: REVISION,
      }],
    })).toBe(true)
  })

  it('queues a steer that depends on a generating Frame', () => {
    expect(shouldSupersedeActiveTurn({
      type: 'steer',
      text: 'Build the detail page after this Frame completes',
      canvasAttachments: [{
        kind: 'canvas_frame',
        frameId: FRAME_ID,
        producingGenerationId: GENERATION_ID,
      }],
    })).toBe(false)
  })

  it('never applies steer supersession to a new prompt', () => {
    expect(shouldSupersedeActiveTurn({
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: 'Build a dashboard',
        skillId: 'od-craft',
      },
    })).toBe(false)
  })
})
