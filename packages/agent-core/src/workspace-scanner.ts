/**
 * 工作空间扫描器
 *
 * Host tools and successful Write/Edit calls can mutate files without carrying the
 * authoritative final bytes in their result. Scan disk after those successful results
 * and emit canvas.page_generating / canvas.page_generated from persisted content.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isHtmlContentReady, type DesignDeviceType, type SSEEvent } from '@design-agent/shared'
import { readProjectDeviceType } from './project-device.js'

export function findHtmlFilesInWorkspace(workspacePath: string): string[] {
  const results: string[] = []
  if (!existsSync(workspacePath)) return results
  scanDir(workspacePath, results)
  return results
}

/** Capture persisted HTML at turn start so resume does not re-publish unchanged pages. */
export function snapshotHtmlFilesInWorkspace(workspacePath: string): Map<string, string> {
  const snapshot = new Map<string, string>()
  for (const fullPath of findHtmlFilesInWorkspace(workspacePath)) {
    try {
      snapshot.set(toRelativePath(fullPath, workspacePath), readFileSync(fullPath, 'utf-8'))
    } catch (error) {
      console.warn(
        `[agent] failed to baseline HTML file ${fullPath}:`,
        (error as Error).message,
      )
    }
  }
  return snapshot
}

function scanDir(dir: string, results: string[]): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry)
    let stat
    try {
      stat = statSync(fullPath)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === '.git' || entry.startsWith('.')) continue
      scanDir(fullPath, results)
    } else if (entry.endsWith('.html')) {
      results.push(fullPath)
    }
  }
}

export function scanAndEmitPageGenerated(
  workspacePath: string,
  generatedFiles: Map<string, string>,
  onEvent: (e: SSEEvent) => void,
  deviceType?: DesignDeviceType,
): number {
  const htmlFiles = findHtmlFilesInWorkspace(workspacePath)
  let newCount = 0
  const resolvedDevice = deviceType ?? readProjectDeviceType(workspacePath)

  for (const fullPath of htmlFiles) {
    const relPath = toRelativePath(fullPath, workspacePath)

    let content: string
    try {
      content = readFileSync(fullPath, 'utf-8')
    } catch (e) {
      console.warn(`[agent] failed to read HTML file ${relPath}:`, (e as Error).message)
      continue
    }

    const prev = generatedFiles.get(relPath)
    if (prev === content) continue

    generatedFiles.set(relPath, content)
    const pageId = canvasPageIdFromHtmlPath(relPath)
    const title = content.match(/<title>(.*?)<\/title>/)?.[1] || basename(relPath, '.html')
    const ready = isHtmlContentReady(content)

    if (!ready) {
      console.log(
        `[agent] workspace scan: skeleton/empty HTML kept generating: ${relPath} (${content.length} bytes)`,
      )
      onEvent({
        type: 'canvas.page_generating',
        data: {
          pageId,
          title,
          description: `${relPath} — waiting for page content`,
          path: relPath,
          deviceType: resolvedDevice,
        },
      })
      continue
    }

    newCount++
    console.log(`[agent] workspace scan found ready HTML: ${relPath} (${content.length} bytes)`)

    onEvent({
      type: 'canvas.page_generated',
      data: {
        pageId,
        path: relPath,
        html: content,
        title,
        deviceType: resolvedDevice,
      },
    })
  }

  return newCount
}

function toRelativePath(fullPath: string, workspacePath: string): string {
  return fullPath.startsWith(workspacePath)
    ? fullPath.slice(workspacePath.length).replace(/^\//, '')
    : fullPath
}

export function extractHtmlTitle(content: string, fallback: string): string {
  return content.match(/<title>(.*?)<\/title>/)?.[1] || fallback
}

/** Align with .design page id convention: page-{slug} for pages/{slug}.html */
export function canvasPageIdFromHtmlPath(relPath: string): string {
  const slug = basename(relPath, '.html')
  return slug.startsWith('page-') ? slug : `page-${slug}`
}
