/**
 * 工作空间扫描器
 *
 * forwardSubagentText: false 时，子 Agent 的 Write 操作不会转发到消息流。
 * 此模块周期性扫描工作空间，检测子 Agent 新写入的 HTML 文件，
 * 及时触发 canvas.page_generating / canvas.page_generated 事件。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isHtmlContentReady, type DesignDeviceType, type SSEEvent } from '@design-agent/shared'
import { readProjectDeviceType } from './project-device.js'
import { latestResumeAgentId } from './agent-dispatch-map.js'

export function findHtmlFilesInWorkspace(workspacePath: string): string[] {
  const results: string[] = []
  if (!existsSync(workspacePath)) return results
  scanDir(workspacePath, results)
  return results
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
      const resumeAgentId = latestResumeAgentId(workspacePath)
      console.log(
        `[agent] workspace scan: skeleton/empty HTML kept generating: ${relPath} (${content.length} bytes)` +
          (resumeAgentId ? `; needsResume agentId=${resumeAgentId.slice(0, 12)}…` : '; needsResume (no agentId yet)'),
      )
      onEvent({
        type: 'canvas.page_generating',
        data: {
          pageId,
          title,
          description: resumeAgentId
            ? `${relPath} — empty/skeleton <main>; resume Agent(${resumeAgentId})`
            : `${relPath} — empty/skeleton <main>; resume required`,
          path: relPath,
          deviceType: resolvedDevice,
          needsResume: true,
          resumeAgentId,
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

export function emitHtmlWriteCanvasEvents(
  relPath: string,
  content: string,
  onEvent: (e: SSEEvent) => void,
  deviceType?: DesignDeviceType,
  workspacePath?: string,
): 'generating' | 'generated' {
  const pageId = canvasPageIdFromHtmlPath(relPath)
  const title = extractHtmlTitle(content, basename(relPath, '.html'))
  if (!isHtmlContentReady(content)) {
    const resumeAgentId = workspacePath ? latestResumeAgentId(workspacePath) : undefined
    console.log(
      `[agent] HTML write is skeleton/empty → canvas.page_generating: ${relPath}` +
        (resumeAgentId ? ` needsResume=${resumeAgentId.slice(0, 12)}…` : ''),
    )
    onEvent({
      type: 'canvas.page_generating',
      data: {
        pageId,
        title,
        description: resumeAgentId
          ? `${relPath} — empty/skeleton <main>; resume Agent(${resumeAgentId})`
          : `${relPath} — empty/skeleton <main>; resume required`,
        path: relPath,
        deviceType,
        needsResume: true,
        resumeAgentId,
      },
    })
    return 'generating'
  }
  onEvent({
    type: 'canvas.page_generated',
    data: {
      pageId,
      path: relPath,
      html: content,
      title,
      deviceType,
    },
  })
  return 'generated'
}
