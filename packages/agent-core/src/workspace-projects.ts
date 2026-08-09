import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  extractHostPageNodes,
  HOST_CONTRACT_LIMITS,
  parseDesignFileHost,
  type DesignDeviceType,
  type DesignPreviewFrame,
} from '@design-agent/shared'

const MAX_WORKSPACE_PROJECTS = 200
const MAX_DESIGN_BYTES = 5 * 1024 * 1024
const PROJECT_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const HTML_SRC_RE = /^pages\/([a-z0-9]+(?:-[a-z0-9]+)*)\.html$/

export type WorkspacePageReference = {
  declaredPageId: string
  title?: string
  htmlSrc: string
  htmlPath: string
  relativeHtmlPath: string
  previewDeviceType?: DesignDeviceType
  previewFrame?: DesignPreviewFrame
}

export type WorkspaceDesignProject = {
  projectId: string
  projectDir: string
  designPath: string
  modifiedAt: number
  deviceType?: DesignDeviceType
  projectName?: string
  pages: WorkspacePageReference[]
}

function isContained(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

function safeRegularFile(rootReal: string, candidate: string): string | null {
  if (!existsSync(candidate)) return null
  try {
    const entry = lstatSync(candidate)
    if (entry.isSymbolicLink() || !entry.isFile()) return null
    const real = realpathSync(candidate)
    return isContained(rootReal, real) ? real : null
  } catch {
    return null
  }
}

/**
 * Discover only Host Contract projects: `{workspace}/{project}/{project}.design`.
 * The bounded, non-recursive walk deliberately ignores symlinks and unregistered HTML.
 */
export function discoverWorkspaceDesignProjects(workspacePath: string): WorkspaceDesignProject[] {
  const workspace = resolve(workspacePath)
  if (!existsSync(workspace)) return []

  let workspaceReal: string
  try {
    const entry = lstatSync(workspace)
    if (entry.isSymbolicLink() || !entry.isDirectory()) return []
    workspaceReal = realpathSync(workspace)
  } catch {
    return []
  }

  let entries
  try {
    entries = readdirSync(workspace, { withFileTypes: true })
  } catch {
    return []
  }

  const projects: WorkspaceDesignProject[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (projects.length >= MAX_WORKSPACE_PROJECTS) break
    if (!entry.isDirectory() || entry.name.startsWith('.') || !PROJECT_ID_RE.test(entry.name)) continue

    const projectDir = join(workspace, entry.name)
    let projectReal: string
    try {
      const projectEntry = lstatSync(projectDir)
      if (projectEntry.isSymbolicLink() || !projectEntry.isDirectory()) continue
      projectReal = realpathSync(projectDir)
      if (!isContained(workspaceReal, projectReal)) continue
    } catch {
      continue
    }

    const designPath = join(projectDir, `${entry.name}.design`)
    const designReal = safeRegularFile(projectReal, designPath)
    if (!designReal) continue

    let designStat
    let raw: unknown
    try {
      designStat = statSync(designReal)
      if (designStat.size > MAX_DESIGN_BYTES) continue
      raw = JSON.parse(readFileSync(designReal, 'utf-8'))
    } catch {
      continue
    }

    const design = parseDesignFileHost(raw)
    if (!design) continue

    const pages: WorkspacePageReference[] = []
    const seenPaths = new Set<string>()
    for (const page of extractHostPageNodes(design).slice(0, HOST_CONTRACT_LIMITS.pagesPerProject)) {
      const match = HTML_SRC_RE.exec(page.devMetadata.htmlSrc)
      if (!match || seenPaths.has(page.devMetadata.htmlSrc)) continue

      const htmlPath = join(projectDir, page.devMetadata.htmlSrc)
      const htmlReal = safeRegularFile(projectReal, htmlPath)
      if (!htmlReal) continue

      seenPaths.add(page.devMetadata.htmlSrc)
      pages.push({
        declaredPageId: page.id,
        title: page.title,
        htmlSrc: page.devMetadata.htmlSrc,
        htmlPath: htmlReal,
        relativeHtmlPath: `${entry.name}/${page.devMetadata.htmlSrc}`,
        previewDeviceType: page.devMetadata.preview?.deviceType,
        previewFrame: page.devMetadata.preview?.frame,
      })
    }

    projects.push({
      projectId: entry.name,
      projectDir,
      designPath: designReal,
      modifiedAt: designStat.mtimeMs,
      deviceType: design.config?.deviceType,
      projectName: design.config?.projectName,
      pages,
    })
  }

  return projects
}
