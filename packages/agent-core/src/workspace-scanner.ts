/**
 * 工作空间扫描器
 *
 * Host tools and successful Write/Edit calls can mutate files without carrying the
 * authoritative final bytes in their result. Scan disk after those successful results
 * and emit canvas.page_generating / canvas.page_generated from persisted content.
 */
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import {
  isHtmlContentReady,
  pageIdFromSlug,
  type DesignDeviceType,
  type AgentEvent,
} from '@design-agent/shared'
import { discoverWorkspaceDesignProjects } from './workspace-projects.js'
import {
  DEFAULT_AGENT_EXECUTION_CONFIG,
  type AgentExecutionConfig,
} from './agent-execution-config.js'
import { computeWorkspaceProjectRevision } from './workspace-revision.js'

export type CanvasScannerLimits = Pick<
  AgentExecutionConfig,
  | 'maxCanvasHtmlBytes'
  | 'maxCanvasHtmlTotalBytes'
  | 'maxCanvasProjectFileBytes'
  | 'maxCanvasProjectTotalBytes'
  | 'maxCanvasProjectFiles'
>

const DEFAULT_SCANNER_LIMITS: CanvasScannerLimits = {
  maxCanvasHtmlBytes: DEFAULT_AGENT_EXECUTION_CONFIG.maxCanvasHtmlBytes,
  maxCanvasHtmlTotalBytes: DEFAULT_AGENT_EXECUTION_CONFIG.maxCanvasHtmlTotalBytes,
  maxCanvasProjectFileBytes: DEFAULT_AGENT_EXECUTION_CONFIG.maxCanvasProjectFileBytes,
  maxCanvasProjectTotalBytes: DEFAULT_AGENT_EXECUTION_CONFIG.maxCanvasProjectTotalBytes,
  maxCanvasProjectFiles: DEFAULT_AGENT_EXECUTION_CONFIG.maxCanvasProjectFiles,
}

/** Read exactly the size approved by statSync; a concurrent file growth cannot allocate more. */
function readBoundedHtml(path: string, bytes: number): string {
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(bytes)
    let offset = 0
    while (offset < bytes) {
      const read = readSync(fd, buffer, offset, bytes - offset, null)
      if (read === 0) break
      offset += read
    }
    return buffer.subarray(0, offset).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

export function findHtmlFilesInWorkspace(workspacePath: string): string[] {
  return discoverWorkspaceDesignProjects(workspacePath)
    .flatMap((project) => project.pages.map((page) => page.htmlPath))
}

export interface WorkspaceCanvasEntry {
  relativePath: string
  content: string
  revision: string
  event: Extract<AgentEvent, { type: 'canvas.page_generating' | 'canvas.page_generated' }>
}

export function inspectWorkspaceCanvas(
  workspacePath: string,
  deviceType?: DesignDeviceType,
  limits: CanvasScannerLimits = DEFAULT_SCANNER_LIMITS,
  publishablePaths?: ReadonlySet<string>,
): WorkspaceCanvasEntry[] {
  const entries: WorkspaceCanvasEntry[] = []
  let totalBytes = 0
  for (const project of discoverWorkspaceDesignProjects(workspacePath)) {
    const pages = publishablePaths
      ? project.pages.filter((page) => publishablePaths.has(page.relativeHtmlPath))
      : project.pages
    if (pages.length === 0) continue
    let projectRevision: string
    try {
      projectRevision = computeWorkspaceProjectRevision(project.projectDir, limits).revision
    } catch (error) {
      console.warn(
        `[agent] skipped canvas project ${project.projectId}:`,
        (error as Error).message,
      )
      continue
    }
    for (const page of pages) {
      let content: string
      try {
        const bytes = statSync(page.htmlPath).size
        if (bytes > limits.maxCanvasHtmlBytes || totalBytes + bytes > limits.maxCanvasHtmlTotalBytes) {
          console.warn(`[agent] skipped oversized HTML canvas file: ${page.relativeHtmlPath}`)
          continue
        }
        content = readBoundedHtml(page.htmlPath, bytes)
        totalBytes += bytes
      } catch (error) {
        console.warn(
          `[agent] failed to inspect HTML file ${page.relativeHtmlPath}:`,
          (error as Error).message,
        )
        continue
      }
      const pageId = canvasPageIdFromHtmlPath(page.relativeHtmlPath)
      const title = extractHtmlTitle(
        content,
        page.title || basename(page.relativeHtmlPath, '.html'),
      )
      const resolvedDevice = page.previewDeviceType ?? project.deviceType ?? deviceType ?? 'desktop'
      const previewFrame = page.previewFrame ?? 'host'
      const event: WorkspaceCanvasEntry['event'] = isHtmlContentReady(content)
        ? {
            type: 'canvas.page_generated',
            data: {
              pageId,
              path: page.relativeHtmlPath,
              title,
              revision: projectRevision,
              deviceType: resolvedDevice,
              previewFrame,
            },
          }
        : {
            type: 'canvas.page_generating',
            data: {
              pageId,
              title,
              path: page.relativeHtmlPath,
              deviceType: resolvedDevice,
              previewFrame,
            },
          }
      entries.push({
        relativePath: page.relativeHtmlPath,
        content,
        revision: projectRevision,
        event,
      })
    }
  }
  return entries
}

/** Capture persisted HTML at turn start so resume does not re-publish unchanged pages. */
export function snapshotHtmlFilesInWorkspace(
  workspacePath: string,
  limits?: CanvasScannerLimits,
): Map<string, string> {
  const snapshot = new Map<string, string>()
  for (const entry of inspectWorkspaceCanvas(workspacePath, undefined, limits)) {
    snapshot.set(entry.relativePath, entry.revision)
  }
  return snapshot
}

/**
 * Add Host-materialized target revisions to the current run baseline.
 *
 * A basedOn draft initially contains publishable source HTML. That copy is
 * preparation, not Agent output, so the scanner must wait for a later project
 * revision before projecting the target as generated.
 */
export function recordHtmlFileBaselines(
  workspacePath: string,
  baseline: Map<string, string>,
  relativePaths: readonly string[],
  limits?: CanvasScannerLimits,
): number {
  const targets = new Set(relativePaths)
  let recorded = 0
  for (const entry of inspectWorkspaceCanvas(workspacePath, undefined, limits, targets)) {
    baseline.set(entry.relativePath, entry.revision)
    recorded += 1
  }
  return recorded
}

export function scanAndEmitPageGenerated(
  workspacePath: string,
  generatedFiles: Map<string, string>,
  onEvent: (e: AgentEvent) => void,
  deviceType?: DesignDeviceType,
  limits?: CanvasScannerLimits,
  publishablePaths?: ReadonlySet<string>,
): number {
  let newCount = 0
  for (const entry of inspectWorkspaceCanvas(
    workspacePath,
    deviceType,
    limits,
    publishablePaths,
  )) {
    if (generatedFiles.get(entry.relativePath) === entry.revision) continue
    generatedFiles.set(entry.relativePath, entry.revision)
    if (entry.event.type === 'canvas.page_generated') {
      newCount++
      console.log(
        `[agent] workspace scan found ready HTML: ${entry.relativePath} (${entry.content.length} bytes)`,
      )
    } else {
      console.log(
        `[agent] workspace scan: skeleton/empty HTML kept generating: ${entry.relativePath} (${entry.content.length} bytes)`,
      )
    }
    onEvent(entry.event)
  }

  return newCount
}

export function extractHtmlTitle(content: string, fallback: string): string {
  return content.match(/<title>(.*?)<\/title>/)?.[1] || fallback
}

/** Align with .design page id convention: page-{slug} for pages/{slug}.html */
export function canvasPageIdFromHtmlPath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.?\//, '')
  const match = normalized.match(/^(?:(.+)\/)?pages\/([^/]+)\.html$/i)
  const slug = match?.[2] || basename(normalized, '.html')
  const pageId = pageIdFromSlug(slug)
  const projectPath = match?.[1]
  return projectPath ? `${projectPath.replace(/\//g, '--')}:${pageId}` : pageId
}
