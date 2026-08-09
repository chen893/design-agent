/**
 * Host Contract 确定性校验（计算型反馈，不靠模型自觉）。
 */
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  extractHostPageNodes,
  isHtmlContentReady,
  parseDesignFileHost,
  pageIdFromSlug,
  slugFromHtmlSrc,
  type DesignDeviceType,
} from '@design-agent/shared'

export type HostContractIssue = {
  level: 'error' | 'warning'
  code: string
  path?: string
  message: string
  hint?: string
}

export type HostContractReport = {
  ok: boolean
  projectDir: string
  designPath?: string
  deviceType?: DesignDeviceType
  pageCount: number
  readyPageCount: number
  issues: HostContractIssue[]
}

function findDesignFiles(projectDir: string): string[] {
  try {
    return readdirSync(projectDir)
      .filter((n) => n.endsWith('.design'))
      .map((n) => join(projectDir, n))
  } catch {
    return []
  }
}

function resolveContainedFile(projectDir: string, relativePath: string): string | null {
  const root = resolve(projectDir)
  const target = resolve(root, relativePath)
  const rel = relative(root, target)
  if (isAbsolute(relativePath) || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null
  }
  try {
    if (lstatSync(target).isSymbolicLink() || !lstatSync(target).isFile()) return null
    const rootReal = realpathSync(root)
    const targetReal = realpathSync(target)
    const realRel = relative(rootReal, targetReal)
    if (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) return null
    return target
  } catch {
    return null
  }
}

/**
 * 校验单个设计项目目录是否符合 Host Contract。
 * @param projectDir 绝对路径，如 …/workspace/coffee-app
 */
export function validateHostContract(projectDir: string): HostContractReport {
  const issues: HostContractIssue[] = []
  let pageCount = 0
  let readyPageCount = 0
  let deviceType: DesignDeviceType | undefined
  let designPath: string | undefined

  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    return {
      ok: false,
      projectDir,
      pageCount: 0,
      readyPageCount: 0,
      issues: [{
        level: 'error',
        code: 'PROJECT_MISSING',
        path: projectDir,
        message: 'Project directory does not exist',
        hint: 'Declare Canvas generation intent before validating a target project',
      }],
    }
  }

  const pagesDir = join(projectDir, 'pages')
  if (!existsSync(pagesDir) || !statSync(pagesDir).isDirectory()) {
    issues.push({
      level: 'error',
      code: 'PAGES_DIR_MISSING',
      path: 'pages/',
      message: 'Missing required directory pages/',
      hint: 'Layout must be {name}/{name}.design + pages/{slug}.html',
    })
  }

  for (const forbidden of ['partials', 'orchestration-summary.json', 'generation-tree.json']) {
    const full = join(projectDir, forbidden)
    if (existsSync(full)) {
      issues.push({
        level: 'warning',
        code: 'FORBIDDEN_ARTIFACT',
        path: forbidden,
        message: `Forbidden host artifact present: ${forbidden}`,
        hint: 'Remove it; Host Contract does not use this file',
      })
    }
  }

  const designFiles = findDesignFiles(projectDir)
  if (designFiles.length === 0) {
    issues.push({
      level: 'error',
      code: 'DESIGN_MISSING',
      message: 'No .design file in project root',
      hint: 'Expected the platform-prepared {project}/{project}.design document',
    })
  } else {
    const expectedName = `${basename(projectDir)}.design`
    const expectedPath = join(projectDir, expectedName)
    if (designFiles.length > 1) {
      issues.push({
        level: 'warning',
        code: 'DESIGN_MULTIPLE',
        message: `Multiple .design files: ${designFiles.map((p) => basename(p)).join(', ')}`,
        hint: `Prefer exactly one: ${basename(projectDir)}.design`,
      })
    }

    if (!existsSync(expectedPath)) {
      issues.push({
        level: 'error',
        code: 'DESIGN_NAME_MISMATCH',
        path: designFiles.map((path) => basename(path)).join(', '),
        message: `.design basename must match project folder (${expectedName})`,
      })
      return { ok: false, projectDir, pageCount, readyPageCount, issues }
    }
    designPath = expectedPath

    const containedDesignPath = resolveContainedFile(projectDir, relative(projectDir, designPath))
    if (!containedDesignPath) {
      issues.push({
        level: 'error',
        code: 'DESIGN_PATH_INVALID',
        path: relative(projectDir, designPath),
        message: '.design must be a regular file inside the project',
      })
      return { ok: false, projectDir, designPath, pageCount, readyPageCount, issues }
    }
    designPath = containedDesignPath

    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(designPath, 'utf-8'))
    } catch (e) {
      issues.push({
        level: 'error',
        code: 'DESIGN_INVALID_JSON',
        path: relative(projectDir, designPath),
        message: e instanceof Error ? e.message : 'Invalid JSON',
      })
      return { ok: false, projectDir, designPath, pageCount, readyPageCount, issues }
    }

    const design = parseDesignFileHost(raw)
    if (!design) {
      issues.push({
        level: 'error',
        code: 'DESIGN_SCHEMA',
        path: relative(projectDir, designPath),
        message: '.design missing data[] or invalid host shape',
        hint: 'Need non-empty data[] and optional config.deviceType / projectName',
      })
    } else {
      deviceType = design.config?.deviceType
      const pages = extractHostPageNodes(design)
      pageCount = pages.length
      if (pages.length === 0) {
        issues.push({
          level: 'error',
          code: 'NO_PAGES',
          path: relative(projectDir, designPath),
          message: 'No valid page nodes (type=page with htmlSrc)',
        })
      }

      const ids = new Set<string>()
      for (const page of pages) {
        if (ids.has(page.id)) {
          issues.push({
            level: 'error',
            code: 'DUPLICATE_PAGE_ID',
            path: page.id,
            message: `Duplicate page id: ${page.id}`,
          })
        }
        ids.add(page.id)

        const slug = slugFromHtmlSrc(page.devMetadata.htmlSrc)
        if (!slug) {
          issues.push({
            level: 'error',
            code: 'HTML_SRC_SHAPE',
            path: page.devMetadata.htmlSrc,
            message: `htmlSrc must be pages/{slug}.html (page ${page.id})`,
          })
          continue
        }

        const expectedId = pageIdFromSlug(slug)
        if (page.id !== expectedId) {
          issues.push({
            level: 'error',
            code: 'PAGE_ID_MISMATCH',
            path: page.id,
            message: `page id should be ${expectedId} for ${page.devMetadata.htmlSrc}`,
            hint: `Rename id to ${expectedId}`,
          })
        }

        const htmlPath = resolveContainedFile(projectDir, page.devMetadata.htmlSrc)
        if (!htmlPath) {
          issues.push({
            level: 'error',
            code: 'HTML_PATH_INVALID',
            path: page.devMetadata.htmlSrc,
            message: `htmlSrc must resolve to a regular file inside the project (${page.id})`,
          })
          continue
        }

        const html = readFileSync(htmlPath, 'utf-8')
        if (isHtmlContentReady(html)) {
          readyPageCount += 1
        } else {
          issues.push({
            level: 'warning',
            code: 'HTML_NOT_READY',
            path: page.devMetadata.htmlSrc,
            message: `Page ${page.id} still skeleton/empty <main>`,
            hint: 'Fill with Write/Edit before marking the task done',
          })
        }
      }
    }
  }

  const hasError = issues.some((i) => i.level === 'error')
  // Soft-ready: structural errors fail; empty pages are warnings so agent can iterate
  return {
    ok: !hasError,
    projectDir,
    designPath,
    deviceType,
    pageCount,
    readyPageCount,
    issues,
  }
}

/** 在 workspace 下解析项目：相对名或绝对路径 */
export function resolveProjectDir(workspacePath: string, project: string): string {
  if (project.startsWith('/') || /^[A-Za-z]:[\\/]/.test(project)) {
    return project
  }
  return join(workspacePath, project)
}
