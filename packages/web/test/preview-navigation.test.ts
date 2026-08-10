import { describe, expect, it } from 'vitest'
import {
  PREVIEW_NAVIGATION_MESSAGE_TYPE,
  type CanvasFrame,
} from '@design-agent/shared'
import {
  parsePreviewNavigationMessage,
  resolvePreviewNavigationFrame,
  resolveWorkspaceHref,
  withPreviewReload,
} from '../src/features/canvas/preview-navigation'

const SESSION_ID = '00000000-0000-4000-8000-000000000001'
const SOURCE_FRAME_ID = '00000000-0000-4000-8000-000000000002'
const TARGET_FRAME_ID = '00000000-0000-4000-8000-000000000003'
const REVISION = 'a'.repeat(64)

describe('Frame preview navigation', () => {
  const source = frame(SOURCE_FRAME_ID, 'draft-1/pages/overview.html', 10)
  const oldTarget = frame(
    '00000000-0000-4000-8000-000000000004',
    'draft-2/pages/schedule.html',
    20,
  )
  const latestTarget = frame(TARGET_FRAME_ID, 'draft-2/pages/schedule.html', 30)

  it('parses only the bounded request contract', () => {
    const valid = message('../../draft-2/pages/schedule.html')
    expect(parsePreviewNavigationMessage(valid)).toEqual(valid)
    expect(parsePreviewNavigationMessage({ ...valid, privateHtml: '<main />' })).toBeUndefined()
  })

  it('resolves sibling project links to the newest matching done Frame', () => {
    const target = resolvePreviewNavigationFrame(
      [source, oldTarget, latestTarget],
      source,
      message('../../draft-2/pages/schedule.html'),
    )
    expect(target?.frameId).toBe(TARGET_FRAME_ID)
  })

  it('rejects stale source identity, external URLs, and self-navigation', () => {
    expect(resolvePreviewNavigationFrame(
      [source, latestTarget],
      source,
      { ...message('../../draft-2/pages/schedule.html'), revision: 'b'.repeat(64) },
    )).toBeUndefined()
    expect(resolveWorkspaceHref(source.path, 'https://example.com/page')).toBeUndefined()
    expect(resolvePreviewNavigationFrame(
      [source, latestTarget],
      source,
      message('./overview.html#details'),
    )).toBeUndefined()
  })

  it('normalizes encoded and root-relative workspace paths', () => {
    expect(resolveWorkspaceHref(
      'draft-1/pages/home.html',
      '../../draft-2/pages/route%20plan.html?mode=demo#top',
    )).toBe('draft-2/pages/route plan.html')
    expect(resolveWorkspaceHref(
      'draft-1/pages/home.html',
      '/draft-3/pages/detail.html',
    )).toBe('draft-3/pages/detail.html')
  })

  it('adds reload cache busting only to reloadable preview URLs', () => {
    expect(withPreviewReload('/api/frame/1', 0)).toBe('/api/frame/1')
    expect(withPreviewReload('data:text/html,preview', 3)).toBe('data:text/html,preview')
    expect(withPreviewReload('/api/frame/1', 3)).toBe('/api/frame/1?reload=3')
    expect(withPreviewReload('/api/frame/1?mode=preview', 3))
      .toBe('/api/frame/1?mode=preview&reload=3')
  })
})

function frame(
  frameId: string,
  path: string,
  updatedAt: number,
): Extract<CanvasFrame, { status: 'done' }> {
  return {
    frameId,
    sessionId: SESSION_ID,
    projectId: path.split('/')[0]!,
    logicalPageId: path,
    title: path,
    status: 'done',
    path,
    snapshotRevision: REVISION,
    contentUrl: `/api/frame/${frameId}`,
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    createdAt: updatedAt,
    updatedAt,
  }
}

function message(href: string) {
  return {
    type: PREVIEW_NAVIGATION_MESSAGE_TYPE,
    requestId: 'navigation-1',
    frameId: SOURCE_FRAME_ID,
    revision: REVISION,
    href,
  } as const
}
