import type { CanvasFrame } from '../src/types'
import { describe, expect, it } from 'vitest'
import {
  reduceCanvasProjection,
  type CanvasProjection,
  type CanvasProjectionEvent,
} from '../src/features/canvas/canvasReducer'

const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const FRAME_ID = '00000000-0000-4000-8000-000000000002'

describe('Canvas Frame projection reducer', () => {
  it('replaces a Frame with the authoritative projection instead of merging stale fields', () => {
    const done: CanvasFrame = {
      ...frameBase(),
      status: 'done',
      path: 'project/pages/home.html',
      snapshotRevision: 'a'.repeat(64),
      contentUrl: '/snapshot/home',
    }
    const generating: CanvasFrame = { ...frameBase(), status: 'generating' }
    const next = reduceCanvasProjection(projection([done]), event({
      type: 'canvas.frame.upsert',
      data: { frame: generating },
    }))

    expect(next.frames).toEqual([generating])
    expect('contentUrl' in next.frames[0]!).toBe(false)
  })

  it('adds and removes Frames solely by stable Frame identity', () => {
    const frame: CanvasFrame = { ...frameBase(), status: 'generating' }
    const added = reduceCanvasProjection(projection(), event({
      type: 'canvas.frame.upsert',
      data: { frame },
    }))
    const removed = reduceCanvasProjection(added, event({
      type: 'canvas.frame.remove',
      data: { frameId: FRAME_ID },
    }))

    expect(added.frames).toEqual([frame])
    expect(removed.frames).toEqual([])
  })
})

function frameBase() {
  return {
    frameId: FRAME_ID,
    sessionId: SESSION_ID,
    projectId: 'project',
    logicalPageId: 'home',
    title: '首页',
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    createdAt: 1,
    updatedAt: 1,
  }
}

function projection(frames: CanvasFrame[] = []): CanvasProjection {
  return { frames, sections: [], generations: [] }
}

function event(value: { type: string; data: unknown }): CanvasProjectionEvent {
  return value as CanvasProjectionEvent
}
