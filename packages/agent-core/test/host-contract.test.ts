import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createDesignProject,
  prepareDesignProjectAssets,
} from '../src/host-contract-scaffold.js'
import { validateHostContract } from '../src/host-contract-validate.js'
import {
  asStructuredHostToolResult,
  validateHostProjects,
} from '../src/host-tools.js'
import { isHtmlContentReady } from '@design-agent/shared'

describe('host contract scaffold + validate', () => {
  let root: string

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it('createDesignProject writes compliant skeleton and validate passes structure', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)

    const created = createDesignProject({
      workspacePath: workspace,
      projectName: 'coffee-app',
      deviceType: 'mobile',
      projectDisplayName: '咖啡点单',
      pages: [
        {
          slug: 'directions',
          title: '方向对比',
          previewDeviceType: 'freeSize',
          previewFrame: 'none',
        },
        { slug: 'index', title: '首页' },
        { slug: 'order-detail', title: '订单详情' },
      ],
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    expect(created.designPath).toBe(join(workspace, 'coffee-app', 'coffee-app.design'))
    expect(created.pages).toHaveLength(3)
    expect(created.pages[0]).toMatchObject({
      pageId: 'page-directions',
      previewDeviceType: 'freeSize',
      previewFrame: 'none',
    })
    expect(created.note).toContain('Read each htmlPath')
    expect(created.note).toContain('before the first Write/Edit')

    const design = JSON.parse(readFileSync(created.designPath, 'utf-8')) as {
      config: { deviceType: string; projectName: string }
      data: {
        id: string
        type: string
        devMetadata: {
          htmlSrc: string
          preview?: { deviceType?: string; frame?: string }
        }
      }[]
    }
    expect(design.config.deviceType).toBe('mobile')
    expect(design.config.projectName).toBe('咖啡点单')
    expect(design.data[0]!.devMetadata).toMatchObject({
      htmlSrc: 'pages/directions.html',
      preview: { deviceType: 'freeSize', frame: 'none' },
    })
    expect(design.data[1]!.devMetadata).toEqual(expect.objectContaining({
      htmlSrc: 'pages/index.html',
    }))
    expect(design.data[1]!.devMetadata.preview).toBeUndefined()

    const html = readFileSync(created.pages[0]!.htmlPath, 'utf-8')
    expect(isHtmlContentReady(html)).toBe(false)

    const report = validateHostContract(created.projectDir)
    expect(report.ok).toBe(true)
    expect(report.pageCount).toBe(3)
    expect(report.readyPageCount).toBe(0)
    expect(report.issues.some((i) => i.code === 'HTML_NOT_READY')).toBe(true)
  })

  it('validates every target project in one bounded request', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    for (const projectName of ['overview', 'schedule']) {
      const created = createDesignProject({
        workspacePath: workspace,
        projectName,
        pages: [{ slug: 'index', title: projectName }],
      })
      expect(created.ok).toBe(true)
    }

    const result = validateHostProjects(workspace, ['overview', 'schedule', 'overview'])

    expect(result.ok).toBe(true)
    expect(result.reports.map((entry) => entry.project)).toEqual(['overview', 'schedule'])
    expect(validateHostProjects(workspace, ['missing-project'])).toMatchObject({
      ok: false,
      reports: [{ project: 'missing-project', ok: false }],
    })
  })

  it('keeps rejected Host-tool diagnostics visible to the Agent', () => {
    const result = asStructuredHostToolResult({
      status: 'rejected',
      reason: 'Every output groupKey must reference a declared group.',
    }, true)

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        status: 'rejected',
        reason: 'Every output groupKey must reference a declared group.',
      },
    })
    expect(result.content[0]?.text).toContain('Every output groupKey')
    expect(result.content[0]?.text).not.toBe('tool error')
  })

  it('rejects non-kebab project_name and never overwrites a duplicate project', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)

    const bad = createDesignProject({
      workspacePath: workspace,
      projectName: 'Coffee App',
      pages: [{ slug: 'index', title: 'Home' }],
    })
    expect(bad.ok).toBe(false)

    const first = createDesignProject({
      workspacePath: workspace,
      projectName: 'demo',
      pages: [{ slug: 'index', title: 'Home' }],
    })
    expect(first.ok).toBe(true)

    const second = createDesignProject({
      workspacePath: workspace,
      projectName: 'demo',
      pages: [{ slug: 'index', title: 'Home' }],
    })
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.error).toMatch(/already exists/)
  })

  it('rejects oversized project specifications before creating any files', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const invalidDevice = createDesignProject({
      workspacePath: root,
      projectName: 'invalid-device',
      deviceType: 'watch' as never,
      pages: [{ slug: 'home', title: 'Home' }],
    })
    const tooManyPages = createDesignProject({
      workspacePath: root,
      projectName: 'too-many-pages',
      pages: Array.from({ length: 501 }, (_, index) => ({
        slug: `page-${index}`,
        title: `Page ${index}`,
      })),
    })
    const longTitle = createDesignProject({
      workspacePath: root,
      projectName: 'long-title',
      pages: [{ slug: 'home', title: 'x'.repeat(201) }],
    })

    expect(invalidDevice).toMatchObject({ ok: false, error: expect.stringContaining('device_type') })
    expect(tooManyPages).toMatchObject({ ok: false, error: expect.stringContaining('500') })
    expect(longTitle).toMatchObject({ ok: false, error: expect.stringContaining('200') })
    expect(readdirSync(root)).toEqual([])
  })

  it('installs declared Skill assets byte-for-byte and returns their page hrefs', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    mkdirSync(workspace)
    mkdirSync(join(skill, 'project-assets'), { recursive: true })
    const source = join(skill, 'project-assets', 'brand.css')
    writeFileSync(source, Buffer.from([0, 1, 2, 10, 13, 255]))

    const created = createDesignProject({
      workspacePath: workspace,
      projectName: 'asset-demo',
      pages: [{ slug: 'index', title: 'Home' }],
      projectAssets: [{
        sourceRoot: skill,
        source: 'project-assets/brand.css',
        path: 'assets/brand.css',
        href: '../assets/brand.css',
      }],
    })

    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.installedAssets).toEqual([{
      source: 'project-assets/brand.css',
      path: join(workspace, 'asset-demo', 'assets', 'brand.css'),
      href: '../assets/brand.css',
    }])
    expect(readFileSync(created.installedAssets[0]!.path)).toEqual(readFileSync(source))
  })

  it('rejects declared Skill asset traversal before creating a project', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    mkdirSync(workspace)
    mkdirSync(skill)
    writeFileSync(join(root, 'secret.css'), 'secret')

    const created = createDesignProject({
      workspacePath: workspace,
      projectName: 'asset-escape',
      pages: [{ slug: 'index', title: 'Home' }],
      projectAssets: [{
        sourceRoot: skill,
        source: '../secret.css',
        path: '../escaped.css',
        href: '../escaped.css',
      }],
    })

    expect(created.ok).toBe(false)
    expect(existsSync(join(workspace, 'asset-escape'))).toBe(false)
    expect(existsSync(join(workspace, 'escaped.css'))).toBe(false)
  })

  it('rejects project assets that can overwrite project-owned files', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    mkdirSync(workspace)
    mkdirSync(join(skill, 'project-assets'), { recursive: true })
    writeFileSync(join(skill, 'project-assets', 'payload.html'), 'payload')

    const created = createDesignProject({
      workspacePath: workspace,
      projectName: 'asset-overwrite',
      pages: [{ slug: 'index', title: 'Home' }],
      projectAssets: [{
        sourceRoot: skill,
        source: 'project-assets/payload.html',
        path: 'pages/index.html',
        href: 'index.html',
      }],
    })

    expect(created.ok).toBe(false)
    expect(existsSync(join(workspace, 'asset-overwrite'))).toBe(false)
  })

  it('rejects a project asset href that does not resolve to its destination', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    mkdirSync(workspace)
    mkdirSync(join(skill, 'project-assets'), { recursive: true })
    writeFileSync(join(skill, 'project-assets', 'brand.css'), 'body {}')

    const created = createDesignProject({
      workspacePath: workspace,
      projectName: 'asset-href',
      pages: [{ slug: 'index', title: 'Home' }],
      projectAssets: [{
        sourceRoot: skill,
        source: 'project-assets/brand.css',
        path: 'assets/brand.css',
        href: '../assets/other.css',
      }],
    })

    expect(created.ok).toBe(false)
    expect(existsSync(join(workspace, 'asset-href'))).toBe(false)
  })

  it('removes the complete staging project when an asset copy fails after an earlier copy', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    mkdirSync(workspace)
    mkdirSync(join(skill, 'project-assets'), { recursive: true })
    writeFileSync(join(skill, 'project-assets', 'first.css'), 'first')
    writeFileSync(join(skill, 'project-assets', 'second.css'), 'second')

    const created = createDesignProject({
      workspacePath: workspace,
      projectName: 'atomic-assets',
      pages: [{ slug: 'index', title: 'Home' }],
      projectAssets: [
        {
          sourceRoot: skill,
          source: 'project-assets/first.css',
          path: 'assets/theme.css',
          href: '../assets/theme.css',
        },
        {
          sourceRoot: skill,
          source: 'project-assets/second.css',
          path: 'assets/theme.css/nested.css',
          href: '../assets/theme.css/nested.css',
        },
      ],
    })

    expect(created.ok).toBe(false)
    expect(existsSync(join(workspace, 'atomic-assets'))).toBe(false)
    expect(readdirSync(workspace)).toEqual([])
  })

  it('installs Skill assets into an existing project and is idempotent for identical bytes', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    mkdirSync(workspace)
    mkdirSync(join(skill, 'project-assets'), { recursive: true })
    writeFileSync(join(skill, 'project-assets', 'brand.css'), 'body { color: #111; }')
    const project = createDesignProject({
      workspacePath: workspace,
      projectName: 'existing-assets',
      pages: [{ slug: 'index', title: 'Home' }],
    })
    expect(project.ok).toBe(true)
    if (!project.ok) return
    const projectAssets = [{
      sourceRoot: skill,
      source: 'project-assets/brand.css',
      path: 'assets/brand.css',
      href: '../assets/brand.css',
    }]

    const installed = prepareDesignProjectAssets({ projectDir: project.projectDir, projectAssets })
    const repeated = prepareDesignProjectAssets({ projectDir: project.projectDir, projectAssets })

    expect(installed).toMatchObject({
      ok: true,
      changed: true,
      installedCount: 1,
      unchangedCount: 0,
      installedAssets: [{ href: '../assets/brand.css' }],
    })
    expect(repeated).toMatchObject({
      ok: true,
      changed: false,
      installedCount: 0,
      unchangedCount: 1,
    })
    expect(readFileSync(join(project.projectDir, 'assets', 'brand.css'), 'utf8'))
      .toBe('body { color: #111; }')
    expect(readdirSync(project.projectDir).some((name) => name.includes('.staging'))).toBe(false)
  })

  it('fails closed when an existing project asset has different bytes', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    mkdirSync(workspace)
    mkdirSync(join(skill, 'project-assets'), { recursive: true })
    writeFileSync(join(skill, 'project-assets', 'brand.css'), 'host bytes')
    const project = createDesignProject({
      workspacePath: workspace,
      projectName: 'asset-conflict',
      pages: [{ slug: 'index', title: 'Home' }],
    })
    expect(project.ok).toBe(true)
    if (!project.ok) return
    const destination = join(project.projectDir, 'assets', 'brand.css')
    writeFileSync(destination, 'project bytes')

    const result = prepareDesignProjectAssets({
      projectDir: project.projectDir,
      projectAssets: [{
        sourceRoot: skill,
        source: 'project-assets/brand.css',
        path: 'assets/brand.css',
        href: '../assets/brand.css',
      }],
    })

    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('conflicts') })
    expect(readFileSync(destination, 'utf8')).toBe('project bytes')
  })

  it('rejects source and destination symlink escapes without partially installing assets', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    const outside = join(root, 'outside')
    mkdirSync(workspace)
    mkdirSync(join(skill, 'project-assets'), { recursive: true })
    mkdirSync(outside)
    writeFileSync(join(skill, 'project-assets', 'safe.css'), 'safe')
    writeFileSync(join(outside, 'escaped.css'), 'escaped')
    symlinkSync(join(outside, 'escaped.css'), join(skill, 'project-assets', 'escaped.css'))
    const project = createDesignProject({
      workspacePath: workspace,
      projectName: 'asset-symlinks',
      pages: [{ slug: 'index', title: 'Home' }],
    })
    expect(project.ok).toBe(true)
    if (!project.ok) return

    const sourceEscape = prepareDesignProjectAssets({
      projectDir: project.projectDir,
      projectAssets: [
        {
          sourceRoot: skill,
          source: 'project-assets/safe.css',
          path: 'assets/safe.css',
          href: '../assets/safe.css',
        },
        {
          sourceRoot: skill,
          source: 'project-assets/escaped.css',
          path: 'assets/escaped.css',
          href: '../assets/escaped.css',
        },
      ],
    })
    expect(sourceEscape).toMatchObject({ ok: false, error: expect.stringContaining('inside the Skill') })
    expect(existsSync(join(project.projectDir, 'assets', 'safe.css'))).toBe(false)

    rmSync(join(project.projectDir, 'assets'), { recursive: true, force: true })
    symlinkSync(outside, join(project.projectDir, 'assets'))
    const destinationEscape = prepareDesignProjectAssets({
      projectDir: project.projectDir,
      projectAssets: [{
        sourceRoot: skill,
        source: 'project-assets/safe.css',
        path: 'assets/safe.css',
        href: '../assets/safe.css',
      }],
    })
    expect(destinationEscape).toMatchObject({ ok: false })
    expect(existsSync(join(outside, 'safe.css'))).toBe(false)
  })

  it('returns an empty idempotent result for a Skill without project assets', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const project = createDesignProject({
      workspacePath: root,
      projectName: 'no-assets',
      pages: [{ slug: 'index', title: 'Home' }],
    })
    expect(project.ok).toBe(true)
    if (!project.ok) return

    expect(prepareDesignProjectAssets({
      projectDir: project.projectDir,
      projectAssets: [],
    })).toEqual({
      ok: true,
      projectDir: project.projectDir,
      installedAssets: [],
      changed: false,
      installedCount: 0,
      unchangedCount: 0,
    })
  })

  it('validate flags page id / htmlSrc mismatch', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const projectDir = join(root, 'broken')
    mkdirSync(join(projectDir, 'pages'), { recursive: true })
    writeFileSync(join(projectDir, 'pages', 'index.html'), '<html><body><main><h1>Hi</h1></main></body></html>')
    writeFileSync(
      join(projectDir, 'broken.design'),
      JSON.stringify({
        data: [{
          id: 'wrong-id',
          type: 'page',
          title: 'Home',
          devMetadata: { htmlSrc: 'pages/index.html' },
        }],
        config: { deviceType: 'desktop' },
      }),
    )

    const report = validateHostContract(projectDir)
    expect(report.ok).toBe(false)
    expect(report.issues.some((i) => i.code === 'PAGE_ID_MISMATCH')).toBe(true)
  })

  it('rejects a .design basename that the Canvas scanner cannot discover', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const projectDir = join(root, 'project')
    mkdirSync(join(projectDir, 'pages'), { recursive: true })
    writeFileSync(join(projectDir, 'pages', 'index.html'), '<main>Ready</main>')
    writeFileSync(join(projectDir, 'different.design'), JSON.stringify({
      data: [{
        id: 'page-index',
        type: 'page',
        devMetadata: { htmlSrc: 'pages/index.html' },
      }],
    }))

    const report = validateHostContract(projectDir)

    expect(report.ok).toBe(false)
    expect(report.issues).toContainEqual(expect.objectContaining({
      level: 'error',
      code: 'DESIGN_NAME_MISMATCH',
    }))
  })

  it('rejects a .design symlink that resolves outside the project', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const projectDir = join(root, 'symlink-design')
    const externalDesignPath = join(root, 'external.design')
    mkdirSync(join(projectDir, 'pages'), { recursive: true })
    writeFileSync(externalDesignPath, JSON.stringify({
      data: [{
        id: 'page-index',
        type: 'page',
        devMetadata: { htmlSrc: 'pages/index.html' },
      }],
    }))
    symlinkSync(externalDesignPath, join(projectDir, 'symlink-design.design'))

    const report = validateHostContract(projectDir)

    expect(report.ok).toBe(false)
    expect(report.issues.some((issue) => issue.code === 'DESIGN_PATH_INVALID')).toBe(true)
  })

  it('rejects an htmlSrc symlink that resolves outside the project', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const projectDir = join(root, 'symlink-html')
    const externalHtmlPath = join(root, 'external.html')
    mkdirSync(join(projectDir, 'pages'), { recursive: true })
    writeFileSync(externalHtmlPath, '<html><body><main><h1>External</h1></main></body></html>')
    symlinkSync(externalHtmlPath, join(projectDir, 'pages', 'index.html'))
    writeFileSync(join(projectDir, 'symlink-html.design'), JSON.stringify({
      data: [{
        id: 'page-index',
        type: 'page',
        devMetadata: { htmlSrc: 'pages/index.html' },
      }],
    }))

    const report = validateHostContract(projectDir)

    expect(report.ok).toBe(false)
    expect(report.readyPageCount).toBe(0)
    expect(report.issues.some((issue) => issue.code === 'HTML_PATH_INVALID')).toBe(true)
  })
})
