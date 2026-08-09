import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CanvasArtifactStore } from '../src/canvas-revisions'
import { computeWorkspaceProjectRevision } from '@design-agent/agent-core'

const REVISION_LIMITS = {
  maxCanvasProjectFileBytes: 1024 * 1024,
  maxCanvasProjectTotalBytes: 4 * 1024 * 1024,
  maxCanvasProjectFiles: 100,
  maxRevisionsPerPage: 100,
} as const

describe('canvas revision store', () => {
  let root = ''

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it('rejects a metadata budget that cannot be represented safely', () => {
    expect(() => new CanvasArtifactStore({
      ...REVISION_LIMITS,
      maxCanvasProjectFiles: Number.MAX_SAFE_INTEGER,
    })).toThrow(/metadata limit.*safe integer/i)
  })

  it('keeps immutable snapshots without restoring over the live workspace', () => {
    root = mkdtempSync(join(tmpdir(), 'canvas-revisions-'))
    const workspacePath = join(root, 'workspace')
    const pagePath = join(workspacePath, 'app', 'pages', 'home.html')
    const themePath = join(workspacePath, 'app', 'assets', 'theme.css')
    mkdirSync(join(workspacePath, 'app', 'pages'), { recursive: true })
    mkdirSync(join(workspacePath, 'app', 'assets'), { recursive: true })
    const store = new CanvasArtifactStore(REVISION_LIMITS)
    const session = { id: 'session-1', workspacePath }

    writeFileSync(pagePath, '<main>Version one</main>')
    writeFileSync(themePath, 'body { color: red; }')
    const firstRevision = computeWorkspaceProjectRevision(
      join(workspacePath, 'app'),
      REVISION_LIMITS,
    ).revision
    store.capture(session, {
      pageId: 'app:page-home',
      path: 'app/pages/home.html',
      title: 'Home',
      revision: firstRevision,
      deviceType: 'mobile',
      previewFrame: 'host',
    })
    store.preparePublication(session, '00000000-0000-4000-8000-000000000001')
    store.commitPublication(session, '00000000-0000-4000-8000-000000000001')
    writeFileSync(pagePath, '<main>Version two</main>')
    writeFileSync(themePath, 'body { color: blue; }')
    const secondRevision = computeWorkspaceProjectRevision(
      join(workspacePath, 'app'),
      REVISION_LIMITS,
    ).revision
    store.capture(session, {
      pageId: 'app:page-home',
      path: 'app/pages/home.html',
      title: 'Home',
      revision: secondRevision,
      deviceType: 'mobile',
      previewFrame: 'host',
    })
    store.preparePublication(session, '00000000-0000-4000-8000-000000000002')
    store.commitPublication(session, '00000000-0000-4000-8000-000000000002')

    expect(store.readFile(session, 'app:page-home', firstRevision, 'pages/home.html')?.toString())
      .toBe('<main>Version one</main>')
    expect(store.readFile(session, 'app:page-home', firstRevision, 'assets/theme.css')?.toString())
      .toBe('body { color: red; }')

    expect(readFileSync(pagePath, 'utf8')).toBe('<main>Version two</main>')
    expect(readFileSync(themePath, 'utf8')).toBe('body { color: blue; }')
    expect(store.readFile(session, 'app:page-home', secondRevision, 'pages/home.html')?.toString())
      .toBe('<main>Version two</main>')
  })

  it('rejects a snapshot when the revision does not match persisted bytes', () => {
    root = mkdtempSync(join(tmpdir(), 'canvas-revisions-'))
    const workspacePath = join(root, 'workspace')
    const pagePath = join(workspacePath, 'app', 'pages', 'home.html')
    mkdirSync(join(workspacePath, 'app', 'pages'), { recursive: true })
    writeFileSync(pagePath, '<main>Changed during projection</main>')
    const store = new CanvasArtifactStore(REVISION_LIMITS)

    expect(() => store.capture({ id: 'session-1', workspacePath }, {
      pageId: 'app:page-home',
      path: 'app/pages/home.html',
      title: 'Home',
      revision: '0'.repeat(64),
    })).toThrow(/revision.*bytes/i)
  })

  it('reuses one immutable project checkpoint for every page projected at that revision', () => {
    root = mkdtempSync(join(tmpdir(), 'canvas-revisions-'))
    const workspacePath = join(root, 'workspace')
    const projectPath = join(workspacePath, 'app')
    const homePath = join(projectPath, 'pages', 'home.html')
    const settingsPath = join(projectPath, 'pages', 'settings.html')
    mkdirSync(join(projectPath, 'pages'), { recursive: true })
    writeFileSync(homePath, '<main>Home one</main>')
    writeFileSync(settingsPath, '<main>Settings one</main>')
    const store = new CanvasArtifactStore(REVISION_LIMITS)
    const session = { id: 'session-1', workspacePath }
    const revision = computeWorkspaceProjectRevision(projectPath, REVISION_LIMITS).revision

    store.capture(session, {
      pageId: 'app:page-home',
      path: 'app/pages/home.html',
      title: 'Home',
      revision,
    })
    writeFileSync(homePath, '<main>Workspace moved on</main>')

    expect(() => store.capture(session, {
      pageId: 'app:page-settings',
      path: 'app/pages/settings.html',
      title: 'Settings',
      revision,
    })).not.toThrow()
    expect(store.readFile(
      session,
      'app:page-settings',
      revision,
      'pages/home.html',
    )?.toString()).toBe('<main>Home one</main>')
  })

  it('keeps prepared checkpoints private and resolves their journal from turn outcome', () => {
    root = mkdtempSync(join(tmpdir(), 'canvas-revisions-'))
    const workspacePath = join(root, 'workspace')
    const projectPath = join(workspacePath, 'app')
    const pagePath = join(projectPath, 'pages', 'home.html')
    mkdirSync(join(projectPath, 'pages'), { recursive: true })
    writeFileSync(pagePath, '<main>Home</main>')
    const store = new CanvasArtifactStore(REVISION_LIMITS)
    const session = { id: 'session-1', workspacePath }
    const revision = computeWorkspaceProjectRevision(projectPath, REVISION_LIMITS).revision
    const input = {
      pageId: 'app:page-home',
      path: 'app/pages/home.html',
      title: 'Home',
      revision,
    }

    store.capture(session, input)
    store.preparePublication(session, '00000000-0000-4000-8000-000000000010')
    store.recoverPublications(session, () => false)
    expect(store.readFile(session, input.pageId, revision, 'pages/home.html')).toBeUndefined()

    store.capture(session, input)
    store.preparePublication(session, '00000000-0000-4000-8000-000000000011')
    store.recoverPublications(
      session,
      (publicationId) => publicationId === '00000000-0000-4000-8000-000000000011',
    )
    expect(store.readFile(session, input.pageId, revision, 'pages/home.html')?.toString())
      .toBe('<main>Home</main>')
  })

  it('rejects conflicting metadata for an immutable page revision', () => {
    root = mkdtempSync(join(tmpdir(), 'canvas-revisions-'))
    const workspacePath = join(root, 'workspace')
    const projectPath = join(workspacePath, 'app')
    const pagePath = join(projectPath, 'pages', 'home.html')
    mkdirSync(join(projectPath, 'pages'), { recursive: true })
    writeFileSync(pagePath, '<main>Home</main>')
    const store = new CanvasArtifactStore(REVISION_LIMITS)
    const session = { id: 'session-1', workspacePath }
    const revision = computeWorkspaceProjectRevision(projectPath, REVISION_LIMITS).revision
    const input = {
      pageId: 'app:page-home',
      path: 'app/pages/home.html',
      title: 'Home',
      revision,
      deviceType: 'mobile' as const,
      previewFrame: 'host' as const,
    }

    store.capture(session, input)

    expect(() => store.capture(session, {
      ...input,
      title: 'Conflicting title',
    })).toThrow(/metadata conflicts/i)
  })

  it('materializes a source snapshot into an isolated target project', () => {
    root = mkdtempSync(join(tmpdir(), 'canvas-revisions-'))
    const workspacePath = join(root, 'workspace')
    const projectPath = join(workspacePath, 'app')
    const pagePath = join(projectPath, 'pages', 'home.html')
    mkdirSync(join(projectPath, 'pages'), { recursive: true })
    writeFileSync(pagePath, '<main>Source</main>')
    writeFileSync(join(projectPath, 'app.design'), JSON.stringify({
      config: { projectName: 'App' },
      data: [{
        id: 'page-home',
        title: 'Home',
        devMetadata: { htmlSrc: 'pages/home.html' },
      }],
    }))
    const store = new CanvasArtifactStore(REVISION_LIMITS)
    const session = { id: 'session-1', workspacePath }
    const revision = computeWorkspaceProjectRevision(projectPath, REVISION_LIMITS).revision
    store.capture(session, {
      pageId: 'app:page-home',
      path: 'app/pages/home.html',
      title: 'Home',
      revision,
    })
    const draft = store.materializeFrameDraft(session, {
      sourcePageId: 'app:page-home',
      sourceRevision: revision,
      targetProjectId: 'draft-home',
      targetTitle: 'Home V2',
    })

    expect(draft.pagePath).toBe('draft-home/pages/home.html')
    expect(readFileSync(join(draft.projectDir, 'pages/home.html'), 'utf8'))
      .toBe('<main>Source</main>')
    expect(existsSync(join(draft.projectDir, 'draft-home.design'))).toBe(true)
    expect(readFileSync(pagePath, 'utf8')).toBe('<main>Source</main>')
    expect(existsSync(join(projectPath, 'app.design'))).toBe(true)
  })
})
