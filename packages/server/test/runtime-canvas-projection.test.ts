import { describe, expect, it } from 'vitest'
import {
  assertWorkspaceRelativePath,
  canvasFrameContentUrl,
} from '../src/runtime-canvas-projection.js'

describe('runtime canvas projection', () => {
  it('normalizes a leading dot without accepting traversal', () => {
    expect(assertWorkspaceRelativePath('./project/pages/home.html')).toBe(
      'project/pages/home.html',
    )
    for (const path of [
      '../private.html',
      'project/../private.html',
      '/absolute.html',
      'project\\private.html',
      'project//private.html',
    ]) {
      expect(() => assertWorkspaceRelativePath(path)).toThrow(
        'Canvas path must be relative to the session workspace',
      )
    }
  })

  it('encodes every public snapshot URL segment', () => {
    expect(canvasFrameContentUrl(
      'session/id',
      'frame id',
      'project/pages/home screen.html',
      'revision/1',
    )).toBe(
      '/api/sessions/session%2Fid/canvas/frames/frame%20id'
      + '/snapshots/revision%2F1/content/pages/home%20screen.html',
    )
  })

  it('requires a path below the project root', () => {
    expect(() => canvasFrameContentUrl('session', 'frame', 'project', 'revision'))
      .toThrow('Canvas path must include a project-relative file')
  })
})
