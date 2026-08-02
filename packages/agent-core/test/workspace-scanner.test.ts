import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SSEEvent } from '@design-agent/shared'
import {
  scanAndEmitPageGenerated,
  snapshotHtmlFilesInWorkspace,
} from '../src/workspace-scanner.js'

describe('workspace scanner run baseline', () => {
  let root = ''

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it('does not re-emit unchanged pages from an earlier turn', () => {
    root = mkdtempSync(join(tmpdir(), 'workspace-scanner-'))
    const pages = join(root, 'project', 'pages')
    mkdirSync(pages, { recursive: true })
    const htmlPath = join(pages, 'home.html')
    writeFileSync(htmlPath, '<!doctype html><html><head><title>Home</title></head><body><main>Existing page content</main></body></html>')

    const baseline = snapshotHtmlFilesInWorkspace(root)
    const events: SSEEvent[] = []
    expect(scanAndEmitPageGenerated(root, baseline, (event) => events.push(event))).toBe(0)
    expect(events).toEqual([])

    writeFileSync(htmlPath, '<!doctype html><html><head><title>Home</title></head><body><main>Updated page content</main></body></html>')
    expect(scanAndEmitPageGenerated(root, baseline, (event) => events.push(event))).toBe(1)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'canvas.page_generated',
      data: { path: 'project/pages/home.html', title: 'Home' },
    })
  })
})
