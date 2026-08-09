import { Router } from 'express'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import { canvasPageIdFromHtmlPath, resolveWorkspacePath } from '@design-agent/agent-core'
import { appError } from '@design-agent/shared'
import {
  canvasArtifactStore,
  runtimeStore,
} from '../runtime-context.js'
import { UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY } from '../workspace-http-policy.js'
import {
  injectPreviewNavigationBridge,
  isIframeDocumentRequest,
} from '../preview-navigation-bridge.js'
import { runtimeConfig } from '../runtime-config.js'

export const router = Router()

// ===== 静态资源服务（供 iframe 预览加载本地 CSS/JS/图片） =====

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
}

/**
 * 静态资源：/api/sessions/:id/workspace/*path
 * 供 iframe <base> 指向，使相对路径的 CSS/JS/图片能正确加载
 */
router.get('/sessions/:id/workspace/*', (req, res) => {
  const session = runtimeStore.getSessionRecord(req.params.id)
  if (!session) return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })

  // Express 5 splat: params may expose wildcard as "" array or "0"
  const rawParams = req.params as unknown as Record<string, string | string[]>
  const splat = rawParams['0'] ?? rawParams['']
  const relPath = Array.isArray(splat) ? splat.join('/') : String(splat ?? '')
  // Fallback: strip route prefix from URL
  const fromUrl = req.path.replace(/^\/sessions\/[^/]+\/workspace\/?/, '')
  const resolvedRel = relPath || fromUrl
  const resolved = resolveWorkspacePath(session.workspacePath, resolvedRel, { mustExist: true })
  if (!resolved.ok) return res.status(400).json({ error: appError('VALIDATION', '文件路径无效') })
  const targetPath = resolved.path

  try {
    const stat = lstatSync(targetPath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return res.status(404).json({ error: appError('NOT_FOUND', 'File not found') })
    }
    const ext = extname(targetPath).toLowerCase()
    const mime = MIME[ext] || 'application/octet-stream'
    res.set('X-Content-Type-Options', 'nosniff')
    if (ext === '.html') {
      // Workspace HTML is Agent-authored and untrusted. The response-level
      // sandbox also applies when the user opens the page as a top-level tab.
      res.set('Content-Security-Policy', UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY)
    }
    res.type(mime).send(readFileSync(targetPath))
  } catch (e) {
    console.error('[files] workspace file read failed:', e)
    res.status(500).json({ error: appError('INTERNAL', '读取工作区文件失败') })
  }
})

router.get('/sessions/:id/canvas/frames/:frameId/snapshots/:revision/content/*', (req, res) => {
  const session = runtimeStore.getSessionRecord(req.params.id)
  if (!session) return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })
  const frame = runtimeStore.getCanvasFrame(session.id, String(req.params.frameId ?? ''))
  if (
    !frame
    || frame.status !== 'done'
    || frame.snapshotRevision !== String(req.params.revision ?? '')
  ) {
    return res.status(404).json({ error: appError('NOT_FOUND', 'Frame 不存在') })
  }
  const rawParams = req.params as unknown as Record<string, string | string[]>
  const splat = rawParams['0'] ?? rawParams['']
  const fromParam = Array.isArray(splat) ? splat.join('/') : String(splat ?? '')
  const fromUrl = req.path.replace(
    /^\/sessions\/[^/]+\/canvas\/frames\/[^/]+\/snapshots\/[^/]+\/content\/?/,
    '',
  )
  const relativePath = fromParam || fromUrl
  try {
    const content = canvasArtifactStore.readFile(
      session,
      canvasPageIdFromHtmlPath(frame.path),
      String(req.params.revision ?? ''),
      relativePath,
    )
    if (!content) return res.status(404).json({ error: appError('NOT_FOUND', '设计稿内容不存在') })
    const ext = extname(relativePath).toLowerCase()
    res.set('X-Content-Type-Options', 'nosniff')
    if (ext === '.html') {
      res.set('Content-Security-Policy', UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY)
    }
    const responseContent = ext === '.html' && isIframeDocumentRequest(req.get('Sec-Fetch-Dest'))
      ? injectPreviewNavigationBridge(content, {
          frameId: frame.frameId,
          revision: String(req.params.revision ?? ''),
        })
      : content
    res.type(MIME[ext] || 'application/octet-stream').send(responseContent)
  } catch (error) {
    console.error('[files] canvas revision read failed:', error)
    res.status(400).json({ error: appError('VALIDATION', '版本文件路径无效') })
  }
})

// ===== 文件浏览 =====

router.get('/sessions/:id/files', (req, res) => {
  const session = runtimeStore.getSessionRecord(req.params.id)
  if (!session) return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })

  try {
    if (!existsSync(session.workspacePath)) return res.json({ files: [], truncated: false })
    if (lstatSync(session.workspacePath).isSymbolicLink()) {
      return res.status(400).json({ error: appError('VALIDATION', 'Symlink paths are not allowed') })
    }
    res.json(walkFiles(session.workspacePath, {
      maxFiles: runtimeConfig.workspaceFileLimit,
      maxDepth: runtimeConfig.workspaceTraversalDepth,
    }))
  } catch (e) {
    console.error('[files] workspace listing failed:', e)
    res.status(500).json({ error: appError('INTERNAL', '读取文件列表失败') })
  }
})

// ===== 文件树遍历 =====

function walkFiles(
  dir: string,
  limits: { maxFiles: number; maxDepth: number },
): { files: string[]; truncated: boolean } {
  const result = { files: [] as string[], truncated: false }
  walk(dir, '', 0, limits, result)
  return result
}

function walk(
  dir: string,
  prefix: string,
  depth: number,
  limits: { maxFiles: number; maxDepth: number },
  result: { files: string[]; truncated: boolean },
): void {
  for (const entry of readdirSync(dir).sort()) {
    if (result.files.length >= limits.maxFiles) {
      result.truncated = true
      return
    }
    const full = join(dir, entry)
    const rel = prefix ? `${prefix}/${entry}` : entry
    const stat = lstatSync(full)
    if (stat.isSymbolicLink()) continue
    if (stat.isDirectory()) {
      if (depth >= limits.maxDepth) {
        result.truncated = true
        continue
      }
      walk(full, rel, depth + 1, limits, result)
    } else {
      result.files.push('/workspace/' + rel)
    }
  }
}
