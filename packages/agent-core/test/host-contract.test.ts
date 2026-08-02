import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDesignProject } from '../src/host-contract-scaffold.js'
import { validateHostContract } from '../src/host-contract-validate.js'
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
        { slug: 'index', title: '首页' },
        { slug: 'order-detail', title: '订单详情' },
      ],
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    expect(created.designPath).toBe(join(workspace, 'coffee-app', 'coffee-app.design'))
    expect(created.pages).toHaveLength(2)
    expect(created.pages[0]!.pageId).toBe('page-index')
    expect(created.note).toContain('Read each htmlPath')
    expect(created.note).toContain('before the first Write/Edit')

    const design = JSON.parse(readFileSync(created.designPath, 'utf-8')) as {
      config: { deviceType: string; projectName: string }
      data: { id: string; type: string; devMetadata: { htmlSrc: string } }[]
    }
    expect(design.config.deviceType).toBe('mobile')
    expect(design.config.projectName).toBe('咖啡点单')
    expect(design.data[0]!.devMetadata.htmlSrc).toBe('pages/index.html')

    const html = readFileSync(created.pages[0]!.htmlPath, 'utf-8')
    expect(isHtmlContentReady(html)).toBe(false)

    const report = validateHostContract(created.projectDir)
    expect(report.ok).toBe(true)
    expect(report.pageCount).toBe(2)
    expect(report.readyPageCount).toBe(0)
    expect(report.issues.some((i) => i.code === 'HTML_NOT_READY')).toBe(true)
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

  it('installs declared Skill assets byte-for-byte and returns their page hrefs', () => {
    root = mkdtempSync(join(tmpdir(), 'host-contract-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    mkdirSync(workspace)
    mkdirSync(join(skill, 'assets'), { recursive: true })
    const source = join(skill, 'assets', 'brand.css')
    writeFileSync(source, Buffer.from([0, 1, 2, 10, 13, 255]))

    const created = createDesignProject({
      workspacePath: workspace,
      projectName: 'asset-demo',
      pages: [{ slug: 'index', title: 'Home' }],
      projectAssets: [{
        sourceRoot: skill,
        source: 'assets/brand.css',
        path: 'assets/brand.css',
        href: '../assets/brand.css',
      }],
    })

    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.installedAssets).toEqual([{
      source: 'assets/brand.css',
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
})
