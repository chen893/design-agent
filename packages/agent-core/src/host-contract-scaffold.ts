/**
 * Host Contract：在 session workspace 内创建合规设计项目骨架。
 * 由 Server 的 CanvasGenerationService 调用；Agent 不直接分配项目或页面路径。
 */
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  DesignDeviceTypeSchema,
  DesignPreviewFrameSchema,
  HOST_CONTRACT_LIMITS,
  KebabSlugSchema,
  pageIdFromSlug,
  type DesignDeviceType,
  type DesignPreviewFrame,
} from '@design-agent/shared'
import { ProjectAssetSchema } from './skill-md.js'
import { discoverWorkspaceDesignProjects } from './workspace-projects.js'
import type { ResolvedDesignSkill } from './design-skills.js'

export type CreateDesignPageInput = {
  slug: string
  title: string
  previewDeviceType?: DesignDeviceType
  previewFrame?: DesignPreviewFrame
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

export type PrepareDesignProjectAssetsInput = {
  projectDir: string
  projectAssets: CreateDesignProjectAssetInput[]
}

export type PrepareDesignProjectAssetsResult =
  | {
      ok: true
      projectDir: string
      installedAssets: InstalledProjectAsset[]
      changed: boolean
      installedCount: number
      unchangedCount: number
    }
  | {
      ok: false
      error: string
    }

export type CreateDesignProjectPageResult = {
  pageId: string
  title: string
  htmlSrc: string
  htmlPath: string
  previewDeviceType: DesignDeviceType
  previewFrame: DesignPreviewFrame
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

type PreparedProjectAsset = InstalledProjectAsset & { sourcePath: string }

function prepareProjectAssets(
  projectDir: string,
  assets: readonly CreateDesignProjectAssetInput[],
): { ok: true; assets: PreparedProjectAsset[] } | { ok: false; error: string } {
  const prepared: PreparedProjectAsset[] = []
  const destinations = new Set<string>()

  for (const asset of assets) {
    const declaration = ProjectAssetSchema.safeParse({
      source: asset.source,
      path: asset.path,
      href: asset.href,
    })
    if (!declaration.success) {
      const issue = declaration.error.issues[0]
      return {
        ok: false,
        error: `invalid project asset declaration (${issue?.path.join('.') || 'asset'}): ${issue?.message || 'invalid value'}`,
      }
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
      href: declaration.data.href,
    })
  }

  return { ok: true, assets: prepared }
}

function validateProjectAssetTarget(
  projectDir: string,
  projectReal: string,
  targetPath: string,
): { ok: true; exists: boolean } | { ok: false; error: string } {
  let existingPath = targetPath
  while (!existsSync(existingPath)) {
    const parent = dirname(existingPath)
    if (parent === existingPath) {
      return { ok: false, error: `cannot resolve project asset destination: ${targetPath}` }
    }
    existingPath = parent
  }

  try {
    const existingStat = lstatSync(existingPath)
    const existingReal = realpathSync(existingPath)
    if (!isContained(projectReal, existingReal)) {
      return { ok: false, error: `project asset destination escapes project: ${targetPath}` }
    }
    if (existingPath !== targetPath && !existingStat.isDirectory()) {
      return { ok: false, error: `project asset destination parent is not a directory: ${existingPath}` }
    }
    if (existingPath === targetPath && (existingStat.isSymbolicLink() || !existingStat.isFile())) {
      return { ok: false, error: `project asset destination is not a regular file: ${targetPath}` }
    }
  } catch (err) {
    return { ok: false, error: `cannot inspect project asset destination ${targetPath}: ${(err as Error).message}` }
  }

  return { ok: true, exists: existingPath === targetPath }
}

function createMissingDirectories(
  projectDir: string,
  targetDir: string,
  createdDirectories: string[],
): void {
  const missing: string[] = []
  let current = targetDir
  while (current !== projectDir && !existsSync(current)) {
    missing.push(current)
    current = dirname(current)
  }
  for (const directory of missing.reverse()) {
    mkdirSync(directory)
    createdDirectories.push(directory)
  }
}

/**
 * Installs the active Skill's declared assets into an existing Host project.
 * Existing identical files are accepted; conflicting project files are never overwritten.
 */
export function prepareDesignProjectAssets(
  input: PrepareDesignProjectAssetsInput,
): PrepareDesignProjectAssetsResult {
  const projectDir = resolve(input.projectDir)
  if (input.projectAssets.length > HOST_CONTRACT_LIMITS.projectAssets) {
    return {
      ok: false,
      error: `project assets cannot exceed ${HOST_CONTRACT_LIMITS.projectAssets} entries`,
    }
  }

  let projectReal: string
  try {
    const projectStat = lstatSync(projectDir)
    if (projectStat.isSymbolicLink() || !projectStat.isDirectory()) {
      return { ok: false, error: `project is not a regular directory: ${projectDir}` }
    }
    projectReal = realpathSync(projectDir)
  } catch (err) {
    return { ok: false, error: `cannot resolve project directory ${projectDir}: ${(err as Error).message}` }
  }

  const prepared = prepareProjectAssets(projectDir, input.projectAssets)
  if (!prepared.ok) return prepared

  const sortedTargets = prepared.assets
    .map((asset) => asset.path)
    .sort((a, b) => a.localeCompare(b))
  for (let index = 1; index < sortedTargets.length; index += 1) {
    if (sortedTargets[index]!.startsWith(sortedTargets[index - 1]! + sep)) {
      return {
        ok: false,
        error: `project asset destinations cannot contain one another: ${sortedTargets[index - 1]}`,
      }
    }
  }

  const missing: PreparedProjectAsset[] = []
  const unchanged: PreparedProjectAsset[] = []
  for (const asset of prepared.assets) {
    const target = validateProjectAssetTarget(projectDir, projectReal, asset.path)
    if (!target.ok) return target
    if (!target.exists) {
      missing.push(asset)
      continue
    }
    try {
      if (!readFileSync(asset.sourcePath).equals(readFileSync(asset.path))) {
        return {
          ok: false,
          error: `project asset conflicts with an existing project file: ${asset.path}`,
        }
      }
    } catch (err) {
      return { ok: false, error: `cannot compare project asset ${asset.path}: ${(err as Error).message}` }
    }
    unchanged.push(asset)
  }

  if (missing.length === 0) {
    return {
      ok: true,
      projectDir,
      installedAssets: prepared.assets.map(({ source, path, href }) => ({ source, path, href })),
      changed: false,
      installedCount: 0,
      unchangedCount: unchanged.length,
    }
  }

  const stagingDir = join(projectDir, `.host-assets.${randomUUID()}.staging`)
  const installedPaths: string[] = []
  const createdDirectories: string[] = []
  try {
    mkdirSync(stagingDir)
    for (const asset of missing) {
      const stagedPath = join(stagingDir, relative(projectDir, asset.path))
      mkdirSync(dirname(stagedPath), { recursive: true })
      copyFileSync(asset.sourcePath, stagedPath)
    }

    for (const asset of missing) {
      const target = validateProjectAssetTarget(projectDir, projectReal, asset.path)
      if (!target.ok) throw new Error(target.error)
      if (target.exists) {
        if (readFileSync(asset.sourcePath).equals(readFileSync(asset.path))) continue
        throw new Error(`project asset conflicts with an existing project file: ${asset.path}`)
      }
      createMissingDirectories(projectDir, dirname(asset.path), createdDirectories)
      const stagedPath = join(stagingDir, relative(projectDir, asset.path))
      linkSync(stagedPath, asset.path)
      installedPaths.push(asset.path)
      unlinkSync(stagedPath)
    }
  } catch (err) {
    for (const path of installedPaths.reverse()) {
      try { unlinkSync(path) } catch { /* best-effort rollback */ }
    }
    for (const directory of createdDirectories.reverse()) {
      try { rmdirSync(directory) } catch { /* directory was not empty or changed concurrently */ }
    }
    rmSync(stagingDir, { recursive: true, force: true })
    return { ok: false, error: `failed to install project assets atomically: ${(err as Error).message}` }
  }
  rmSync(stagingDir, { recursive: true, force: true })

  return {
    ok: true,
    projectDir,
    installedAssets: prepared.assets.map(({ source, path, href }) => ({ source, path, href })),
    changed: installedPaths.length > 0,
    installedCount: installedPaths.length,
    unchangedCount: prepared.assets.length - installedPaths.length,
  }
}

/**
 * Finds previously installed Host assets by declaration, destination, and exact bytes.
 * Returned paths include the project id so protection does not leak across projects.
 */
export function discoverHostOwnedProjectAssetPaths(
  workspacePath: string,
  skills: readonly ResolvedDesignSkill[],
): string[] {
  const workspace = resolve(workspacePath)
  const discovered = new Set<string>()
  for (const project of discoverWorkspaceDesignProjects(workspace)) {
    for (const skill of skills) {
      const prepared = prepareProjectAssets(
        project.projectDir,
        skill.projectAssets.map((asset) => ({ ...asset, sourceRoot: skill.dir })),
      )
      if (!prepared.ok) continue
      for (const asset of prepared.assets) {
        try {
          const targetStat = lstatSync(asset.path)
          if (targetStat.isSymbolicLink() || !targetStat.isFile()) continue
          const targetReal = realpathSync(asset.path)
          const projectReal = realpathSync(project.projectDir)
          if (!isContained(projectReal, targetReal)) continue
          const sourceStat = statSync(asset.sourcePath)
          if (sourceStat.size !== targetStat.size) continue
          if (!readFileSync(asset.sourcePath).equals(readFileSync(asset.path))) continue
          discovered.add(relative(workspace, asset.path).split(sep).join('/'))
        } catch {
          // Files can change between discovery and access; unmatched files stay project-owned.
        }
      }
    }
  }
  return [...discovered].sort()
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

  if (!Array.isArray(input.pages) || input.pages.length === 0) {
    return {
      ok: false,
      error: 'pages must be a non-empty array',
      hint: 'Pass at least one { slug, title }, e.g. { slug: "index", title: "首页" }',
    }
  }
  if (input.pages.length > HOST_CONTRACT_LIMITS.pagesPerProject) {
    return {
      ok: false,
      error: `pages cannot exceed ${HOST_CONTRACT_LIMITS.pagesPerProject} entries`,
    }
  }

  const deviceTypeParsed = DesignDeviceTypeSchema.safeParse(input.deviceType ?? 'desktop')
  if (!deviceTypeParsed.success) {
    return { ok: false, error: `invalid device_type: ${String(input.deviceType)}` }
  }
  const deviceType = deviceTypeParsed.data
  const displayName = (typeof input.projectDisplayName === 'string'
    ? input.projectDisplayName.trim()
    : '') || projectName
  if (displayName.length > HOST_CONTRACT_LIMITS.projectDisplayNameCharacters) {
    return {
      ok: false,
      error: `project_display_name cannot exceed ${HOST_CONTRACT_LIMITS.projectDisplayNameCharacters} characters`,
    }
  }
  if ((input.projectAssets?.length ?? 0) > HOST_CONTRACT_LIMITS.projectAssets) {
    return {
      ok: false,
      error: `project assets cannot exceed ${HOST_CONTRACT_LIMITS.projectAssets} entries`,
    }
  }

  const workspacePath = resolve(input.workspacePath)
  if (!existsSync(workspacePath)) {
    return { ok: false, error: `workspace_path does not exist: ${workspacePath}` }
  }

  const projectDir = join(workspacePath, projectName)
  const escapeErr = assertInsideWorkspace(workspacePath, projectDir)
  if (escapeErr) return { ok: false, error: escapeErr }

  const stagingDir = join(workspacePath, `.${projectName}.${randomUUID()}.staging`)
  const stagingDesignPath = join(stagingDir, `${projectName}.design`)
  const stagingPagesDir = join(stagingDir, 'pages')
  const preparedAssets = prepareProjectAssets(stagingDir, input.projectAssets ?? [])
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

    const title = (typeof page.title === 'string' ? page.title.trim() : '') || slug
    if (title.length > HOST_CONTRACT_LIMITS.pageTitleCharacters) {
      return {
        ok: false,
        error: `page title cannot exceed ${HOST_CONTRACT_LIMITS.pageTitleCharacters} characters: ${slug}`,
      }
    }
    const previewDeviceTypeParsed = DesignDeviceTypeSchema.safeParse(
      page.previewDeviceType ?? deviceType,
    )
    if (!previewDeviceTypeParsed.success) {
      return {
        ok: false,
        error: `invalid preview device type for page ${slug}: ${String(page.previewDeviceType)}`,
      }
    }
    const previewFrameParsed = DesignPreviewFrameSchema.safeParse(page.previewFrame ?? 'host')
    if (!previewFrameParsed.success) {
      return {
        ok: false,
        error: `invalid preview frame for page ${slug}: ${String(page.previewFrame)}`,
      }
    }
    const previewDeviceType = previewDeviceTypeParsed.data
    const previewFrame = previewFrameParsed.data
    const htmlSrc = `pages/${slug}.html`
    const pageId = pageIdFromSlug(slug)
    const htmlPath = join(stagingDir, htmlSrc)
    const htmlEscape = assertInsideWorkspace(workspacePath, htmlPath)
    if (htmlEscape) return { ok: false, error: htmlEscape }

    pageResults.push({
      pageId,
      title,
      htmlSrc,
      htmlPath,
      previewDeviceType,
      previewFrame,
    })
    dataNodes.push({
      id: pageId,
      title,
      type: 'page',
      version: 1,
      createdAt: Date.now(),
      devMetadata: {
        htmlSrc,
        interactions: [],
        ...(
          page.previewDeviceType !== undefined || page.previewFrame !== undefined
            ? {
                preview: {
                  ...(page.previewDeviceType !== undefined
                    ? { deviceType: previewDeviceType }
                    : {}),
                  ...(page.previewFrame !== undefined ? { frame: previewFrame } : {}),
                },
              }
            : {}
        ),
      },
      canvasData: { x: 0, y: 0, group: 0 },
    })
  }

  const designDoc = {
    data: dataNodes,
    config: {
      autoLayout: true,
      deviceType,
      projectName: displayName,
    },
  }
  try {
    mkdirSync(stagingPagesDir, { recursive: true })
    mkdirSync(join(stagingDir, 'assets'), { recursive: true })
    for (const page of pageResults) {
      mkdirSync(dirname(page.htmlPath), { recursive: true })
      writeFileSync(page.htmlPath, pageSkeletonHtml(page.title), 'utf-8')
    }
    writeFileSync(stagingDesignPath, JSON.stringify(designDoc, null, 2) + '\n', 'utf-8')
    for (const asset of preparedAssets.assets) {
      mkdirSync(dirname(asset.path), { recursive: true })
      copyFileSync(asset.sourcePath, asset.path)
    }
    renameSync(stagingDir, projectDir)
  } catch (err) {
    rmSync(stagingDir, { recursive: true, force: true })
    return { ok: false, error: `failed to create project atomically: ${(err as Error).message}` }
  }

  const designPath = join(projectDir, `${projectName}.design`)
  const committedPages = pageResults.map((page) => ({
    ...page,
    htmlPath: join(projectDir, page.htmlSrc),
  }))
  const installedAssets = preparedAssets.assets.map(({ source, path, href }) => ({
    source,
    path: join(projectDir, relative(stagingDir, path)),
    href,
  }))

  return {
    ok: true,
    projectDir,
    designPath,
    projectName,
    deviceType,
    pages: committedPages,
    installedAssets,
    note:
      'Skeleton files already exist (empty <main>). Read each htmlPath exactly once before the first Write/Edit ' +
      'because Claude Code enforces read-before-write; do not discover or recreate the paths. ' +
      'Declared Skill assets are already installed; use the returned installedAssets href values without reading or copying them. ' +
      'Call validate_host_contract before finishing.',
  }
}
