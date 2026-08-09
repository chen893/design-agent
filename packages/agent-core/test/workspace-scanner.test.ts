import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SSEEvent } from '@design-agent/shared'
import {
  inspectWorkspaceCanvas,
  recordHtmlFileBaselines,
  scanAndEmitPageGenerated,
  snapshotHtmlFilesInWorkspace,
} from '../src/workspace-scanner.js'
import { DEFAULT_AGENT_EXECUTION_CONFIG } from '../src/agent-execution-config.js'
import { createDesignProject } from '../src/host-contract-scaffold.js'

describe('workspace scanner run baseline', () => {
  let root = ''

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it('does not re-emit unchanged pages from an earlier turn', () => {
    root = mkdtempSync(join(tmpdir(), 'workspace-scanner-'))
    const created = createDesignProject({
      workspacePath: root,
      projectName: 'project',
      pages: [{ slug: 'home', title: 'Home' }],
    })
    if (!created.ok) throw new Error(created.error)
    const htmlPath = created.pages[0]!.htmlPath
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
      data: {
        pageId: 'project:page-home',
        path: 'project/pages/home.html',
        title: 'Home',
        revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    })
  })

  it('does not publish a Host-materialized basedOn draft before the Agent changes it', () => {
    root = mkdtempSync(join(tmpdir(), 'workspace-scanner-'))
    const baseline = snapshotHtmlFilesInWorkspace(root)
    const created = createDesignProject({
      workspacePath: root,
      projectName: 'fork-target',
      pages: [{ slug: 'home', title: 'Home variant' }],
    })
    if (!created.ok) throw new Error(created.error)
    const htmlPath = created.pages[0]!.htmlPath
    writeFileSync(htmlPath, '<main>Copied source snapshot</main>')

    expect(recordHtmlFileBaselines(
      root,
      baseline,
      ['fork-target/pages/home.html'],
    )).toBe(1)
    const events: SSEEvent[] = []
    expect(scanAndEmitPageGenerated(root, baseline, (event) => events.push(event))).toBe(0)
    expect(events).toEqual([])

    writeFileSync(htmlPath, '<main>Agent-authored variant</main>')
    expect(scanAndEmitPageGenerated(root, baseline, (event) => events.push(event))).toBe(1)
    expect(events).toEqual([
      expect.objectContaining({
        type: 'canvas.page_generated',
        data: expect.objectContaining({ path: 'fork-target/pages/home.html' }),
      }),
    ])
  })

  it('skips oversized registered HTML before reading it', async () => {
    root = mkdtempSync(join(tmpdir(), 'workspace-scanner-'))
    const created = createDesignProject({
      workspacePath: root,
      projectName: 'project',
      pages: [{ slug: 'home', title: 'Home' }],
    })
    if (!created.ok) throw new Error(created.error)
    writeFileSync(created.pages[0]!.htmlPath, '<main>' + 'x'.repeat(2_048) + '</main>')

    expect(inspectWorkspaceCanvas(root, undefined, {
      maxCanvasHtmlBytes: 1_024,
      maxCanvasHtmlTotalBytes: 1_024,
      maxCanvasProjectFileBytes: 4_096,
      maxCanvasProjectTotalBytes: 16_384,
      maxCanvasProjectFiles: 100,
    })).toEqual([])
  })

  it('re-emits every registered page when a shared project asset changes', () => {
    root = mkdtempSync(join(tmpdir(), 'workspace-scanner-'))
    const created = createDesignProject({
      workspacePath: root,
      projectName: 'shared-style-app',
      pages: [
        { slug: 'home', title: 'Home' },
        { slug: 'settings', title: 'Settings' },
      ],
    })
    if (!created.ok) throw new Error(created.error)
    for (const page of created.pages) {
      writeFileSync(page.htmlPath, `<main>${page.title}</main>`)
    }
    const baseline = snapshotHtmlFilesInWorkspace(root)
    const events: SSEEvent[] = []

    writeFileSync(join(created.projectDir, 'theme.css'), ':root { --accent: red; }')

    expect(scanAndEmitPageGenerated(root, baseline, (event) => events.push(event))).toBe(2)
    expect(events).toHaveLength(2)
    expect(new Set(events.map((event) => (
      event.type === 'canvas.page_generated' ? event.data.revision : undefined
    ))).size).toBe(1)
  })

  it('publishes only manifest targets from a copied multi-page project', () => {
    root = mkdtempSync(join(tmpdir(), 'workspace-scanner-'))
    const created = createDesignProject({
      workspacePath: root,
      projectName: 'multi-page-draft',
      pages: [
        { slug: 'home', title: 'Home' },
        { slug: 'settings', title: 'Settings' },
      ],
    })
    if (!created.ok) throw new Error(created.error)
    for (const page of created.pages) writeFileSync(page.htmlPath, `<main>${page.title}</main>`)

    const baseline = new Map<string, string>()
    const publishablePaths = new Set(['multi-page-draft/pages/home.html'])
    expect(recordHtmlFileBaselines(
      root,
      baseline,
      [...publishablePaths],
    )).toBe(1)

    writeFileSync(join(created.projectDir, 'theme.css'), ':root { --accent: red; }')
    const events: SSEEvent[] = []
    expect(scanAndEmitPageGenerated(
      root,
      baseline,
      (event) => events.push(event),
      undefined,
      undefined,
      publishablePaths,
    )).toBe(1)
    expect(events).toEqual([
      expect.objectContaining({
        type: 'canvas.page_generated',
        data: expect.objectContaining({ path: 'multi-page-draft/pages/home.html' }),
      }),
    ])
  })

  it('accepts the full execution config used by the runtime scanner', () => {
    root = mkdtempSync(join(tmpdir(), 'workspace-scanner-'))
    const created = createDesignProject({
      workspacePath: root,
      projectName: 'runtime-config-app',
      pages: [{ slug: 'home', title: 'Home' }],
    })
    if (!created.ok) throw new Error(created.error)
    writeFileSync(created.pages[0]!.htmlPath, '<main>Runtime config page</main>')

    const baseline = snapshotHtmlFilesInWorkspace(root, DEFAULT_AGENT_EXECUTION_CONFIG)

    expect(baseline).toEqual(new Map([
      ['runtime-config-app/pages/home.html', expect.stringMatching(/^[a-f0-9]{64}$/)],
    ]))
  })

  it('projects page preview metadata independently in a nine-page mobile app', () => {
    root = mkdtempSync(join(tmpdir(), 'workspace-scanner-'))
    const created = createDesignProject({
      workspacePath: root,
      projectName: 'travel-app',
      deviceType: 'mobile',
      pages: [
        {
          slug: 'directions',
          title: 'Directions',
          previewDeviceType: 'freeSize',
          previewFrame: 'none',
        },
        ...['home', 'search', 'results', 'detail', 'saved', 'booking', 'profile', 'settings']
          .map((slug) => ({ slug, title: slug })),
      ],
    })
    if (!created.ok) throw new Error(created.error)
    for (const page of created.pages) {
      writeFileSync(
        page.htmlPath,
        `<!doctype html><html><head><title>${page.title}</title></head><body><main>${page.title}</main></body></html>`,
      )
    }

    const entries = inspectWorkspaceCanvas(root)

    expect(entries).toHaveLength(9)
    expect(entries[0]!.event.data).toMatchObject({
      pageId: 'travel-app:page-directions',
      deviceType: 'freeSize',
      previewFrame: 'none',
    })
    expect(entries.slice(1).every((entry) => (
      entry.event.data.deviceType === 'mobile'
      && entry.event.data.previewFrame === 'host'
    ))).toBe(true)
  })
})
