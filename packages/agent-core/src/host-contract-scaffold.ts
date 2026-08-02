/**
 * Host Contract：在 session workspace 内创建合规设计项目骨架。
 * 供 MCP create_design_project 调用；结果回传 Agent，不静默建盘。
 */
import { copyFileSync, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  DesignDeviceTypeSchema,
  KebabSlugSchema,
  pageIdFromSlug,
  type DesignDeviceType,
} from '@design-agent/shared'

export type CreateDesignPageInput = {
  slug: string
  title: string
}

export type CreateDesignProjectInput = {
  workspacePath: string
  projectName: string
  deviceType?: DesignDeviceType
  projectDisplayName?: string
  pages: CreateDesignPageInput[]
  projectAssets?: CreateDesignProjectAssetInput[]
}

export type CreateDesignProjectAssetInput = {
  sourceRoot: string
  source: string
  path: string
  href: string
}

export type InstalledProjectAsset = {
  source: string
  path: string
  href: string
}

export type CreateDesignProjectPageResult = {
  pageId: string
  title: string
  htmlSrc: string
  htmlPath: string
}

export type CreateDesignProjectResult =
  | {
      ok: true
      projectDir: string
      designPath: string
      projectName: string
      deviceType: DesignDeviceType
      pages: CreateDesignProjectPageResult[]
      installedAssets: InstalledProjectAsset[]
      note: string
    }
  | {
      ok: false
      error: string
      hint?: string
    }

function assertInsideWorkspace(workspacePath: string, targetPath: string): string | null {
  const root = resolve(workspacePath)
  const target = resolve(targetPath)
  if (target !== root && !target.startsWith(root + sep)) {
    return `path escapes workspace: ${targetPath}`
  }
  return null
}

function isContained(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

function validRelativeAssetPath(value: string): boolean {
  if (!value || isAbsolute(value) || value.includes('\\')) return false
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

type PreparedProjectAsset = InstalledProjectAsset & { sourcePath: string }

function prepareProjectAssets(
  projectDir: string,
  assets: readonly CreateDesignProjectAssetInput[],
): { ok: true; assets: PreparedProjectAsset[] } | { ok: false; error: string } {
  const prepared: PreparedProjectAsset[] = []
  const destinations = new Set<string>()

  for (const asset of assets) {
    if (!validRelativeAssetPath(asset.source)) {
      return { ok: false, error: `invalid project asset source: ${asset.source}` }
    }
    if (!validRelativeAssetPath(asset.path)) {
      return { ok: false, error: `invalid project asset path: ${asset.path}` }
    }
    if (!asset.href.trim()) {
      return { ok: false, error: `project asset href is required: ${asset.source}` }
    }

    const sourceRoot = resolve(asset.sourceRoot)
    const sourcePath = resolve(sourceRoot, asset.source)
    const targetPath = resolve(projectDir, asset.path)
    if (!isContained(sourceRoot, sourcePath)) {
      return { ok: false, error: `project asset source escapes Skill root: ${asset.source}` }
    }
    if (!isContained(projectDir, targetPath)) {
      return { ok: false, error: `project asset path escapes project: ${asset.path}` }
    }
    if (!existsSync(sourceRoot) || !existsSync(sourcePath)) {
      return { ok: false, error: `project asset source does not exist: ${asset.source}` }
    }

    try {
      const sourceRootReal = realpathSync(sourceRoot)
      const sourceReal = realpathSync(sourcePath)
      if (!isContained(sourceRootReal, sourceReal) || !statSync(sourceReal).isFile()) {
        return { ok: false, error: `project asset source is not a file inside the Skill: ${asset.source}` }
      }
    } catch (err) {
      return { ok: false, error: `cannot resolve project asset source ${asset.source}: ${(err as Error).message}` }
    }

    if (destinations.has(targetPath)) {
      return { ok: false, error: `duplicate project asset path: ${asset.path}` }
    }
    destinations.add(targetPath)
    prepared.push({
      source: asset.source,
      sourcePath,
      path: targetPath,
      href: asset.href,
    })
  }

  return { ok: true, assets: prepared }
}

function pageSkeletonHtml(title: string): string {
  const safe = title.replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safe}</title>
</head>
<body>
  <main></main>
</body>
</html>
`
}

/**
 * 创建 `{project}/{project}.design` + `pages/{slug}.html` 骨架。
 * 骨架 HTML 故意空 `<main>`，画布显示 generating，直到 Agent 填入实质内容。
 */
export function createDesignProject(input: CreateDesignProjectInput): CreateDesignProjectResult {
  const nameParsed = KebabSlugSchema.safeParse(input.projectName)
  if (!nameParsed.success) {
    return {
      ok: false,
      error: `project_name must be kebab-case (got "${input.projectName}")`,
      hint: 'Example: coffee-app, order-flow',
    }
  }
  const projectName = nameParsed.data

  if (!input.pages?.length) {
    return {
      ok: false,
      error: 'pages must be a non-empty array',
      hint: 'Pass at least one { slug, title }, e.g. { slug: "index", title: "首页" }',
    }
  }

  const deviceType = DesignDeviceTypeSchema.catch('desktop').parse(input.deviceType ?? 'desktop')
  const displayName = (input.projectDisplayName?.trim() || projectName)

  const workspacePath = resolve(input.workspacePath)
  if (!existsSync(workspacePath)) {
    return { ok: false, error: `workspace_path does not exist: ${workspacePath}` }
  }

  const projectDir = join(workspacePath, projectName)
  const escapeErr = assertInsideWorkspace(workspacePath, projectDir)
  if (escapeErr) return { ok: false, error: escapeErr }

  const designPath = join(projectDir, `${projectName}.design`)
  const pagesDir = join(projectDir, 'pages')
  const preparedAssets = prepareProjectAssets(projectDir, input.projectAssets ?? [])
  if (!preparedAssets.ok) return preparedAssets

  if (existsSync(projectDir)) {
    return {
      ok: false,
      error: `project already exists: ${projectName}/`,
      hint: 'Reuse it or pick another project_name. The Host tool never overwrites projects.',
    }
  }

  const pageResults: CreateDesignProjectPageResult[] = []
  const dataNodes: unknown[] = []
  const seenSlugs = new Set<string>()

  for (const page of input.pages) {
    const slugParsed = KebabSlugSchema.safeParse(page.slug)
    if (!slugParsed.success) {
      return {
        ok: false,
        error: `page slug must be kebab-case (got "${page.slug}")`,
        hint: 'Example: index, order-detail',
      }
    }
    const slug = slugParsed.data
    if (seenSlugs.has(slug)) {
      return { ok: false, error: `duplicate page slug: ${slug}` }
    }
    seenSlugs.add(slug)

    const title = page.title?.trim() || slug
    const htmlSrc = `pages/${slug}.html`
    const pageId = pageIdFromSlug(slug)
    const htmlPath = join(projectDir, htmlSrc)
    const htmlEscape = assertInsideWorkspace(workspacePath, htmlPath)
    if (htmlEscape) return { ok: false, error: htmlEscape }

    pageResults.push({ pageId, title, htmlSrc, htmlPath })
    dataNodes.push({
      id: pageId,
      title,
      type: 'page',
      version: 1,
      createdAt: Date.now(),
      devMetadata: {
        htmlSrc,
        interactions: [],
      },
      canvasData: { x: 0, y: 0, group: 0 },
    })
  }

  mkdirSync(pagesDir, { recursive: true })
  mkdirSync(join(projectDir, 'assets'), { recursive: true })

  for (const page of pageResults) {
    mkdirSync(dirname(page.htmlPath), { recursive: true })
    writeFileSync(page.htmlPath, pageSkeletonHtml(page.title), 'utf-8')
  }

  const designDoc = {
    data: dataNodes,
    config: {
      autoLayout: true,
      deviceType,
      projectName: displayName,
    },
  }
  writeFileSync(designPath, JSON.stringify(designDoc, null, 2) + '\n', 'utf-8')

  try {
    for (const asset of preparedAssets.assets) {
      mkdirSync(dirname(asset.path), { recursive: true })
      copyFileSync(asset.sourcePath, asset.path)
    }
  } catch (err) {
    return { ok: false, error: `failed to install project assets: ${(err as Error).message}` }
  }

  return {
    ok: true,
    projectDir,
    designPath,
    projectName,
    deviceType,
    pages: pageResults,
    installedAssets: preparedAssets.assets.map(({ source, path, href }) => ({ source, path, href })),
    note:
      'Skeleton files already exist (empty <main>). Read each htmlPath exactly once before the first Write/Edit ' +
      'because Claude Code enforces read-before-write; do not discover or recreate the paths. ' +
      'Declared Skill assets are already installed; use the returned installedAssets href values without reading or copying them. ' +
      'Call validate_host_contract before finishing.',
  }
}
