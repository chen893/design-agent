import { Router } from 'express'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, extname } from 'node:path'
import { getSession } from '@design-agent/agent-core'
import { appError } from '@design-agent/shared'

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
router.get('/sessions/:id/workspace/*', async (req, res) => {
  const session = await getSession(req.params.id)
  if (!session) return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })

  // Express 5 splat: params may expose wildcard as "" array or "0"
  const rawParams = req.params as unknown as Record<string, string | string[]>
  const splat = rawParams['0'] ?? rawParams['']
  const relPath = Array.isArray(splat) ? splat.join('/') : String(splat ?? '')
  // Fallback: strip route prefix from URL
  const fromUrl = req.path.replace(/^\/sessions\/[^/]+\/workspace\/?/, '')
  const resolvedRel = relPath || fromUrl
  const targetPath = resolvePath(session.workspacePath, '/' + resolvedRel)
  if (!targetPath) return res.status(400).json({ error: appError('VALIDATION', 'Invalid path') })

  try {
    if (!existsSync(targetPath) || !statSync(targetPath).isFile()) {
      return res.status(404).json({ error: appError('NOT_FOUND', 'File not found') })
    }
    const ext = extname(targetPath).toLowerCase()
    const mime = MIME[ext] || 'application/octet-stream'
    res.type(mime).send(readFileSync(targetPath))
  } catch (e) {
    res.status(500).json({ error: appError('INTERNAL', String(e)) })
  }
})

// ===== 文件浏览 =====

router.get('/sessions/:id/files', async (req, res) => {
  const session = await getSession(req.params.id)
  if (!session) return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })

  const reqPath = (req.query.path as string) || '/workspace'
  const targetPath = resolvePath(session.workspacePath, reqPath)
  if (!targetPath) return res.status(400).json({ error: appError('VALIDATION', 'Invalid path') })

  try {
    if (!existsSync(targetPath)) return res.json([])
    res.json(walkFiles(targetPath, reqPath))
  } catch (e) {
    res.status(500).json({ error: appError('INTERNAL', String(e)) })
  }
})

router.get('/sessions/:id/files/read', async (req, res) => {
  const session = await getSession(req.params.id)
  if (!session) return res.status(404).json({ error: appError('SESSION_NOT_FOUND') })

  const reqPath = req.query.path as string
  if (!reqPath) return res.status(400).json({ error: appError('VALIDATION', 'path required') })

  const targetPath = resolvePath(session.workspacePath, reqPath)
  if (!targetPath) return res.status(400).json({ error: appError('VALIDATION', 'Invalid path') })

  try {
    if (!existsSync(targetPath)) return res.status(404).json({ error: appError('NOT_FOUND', 'File not found') })
    const content = readFileSync(targetPath, 'utf-8')
    res.type('text/plain').send(content)
  } catch (e) {
    res.status(500).json({ error: appError('INTERNAL', String(e)) })
  }
})

// ===== 路径解析（防目录遍历） =====

/**
 * 安全解析路径，防止目录遍历
 * /workspace → basePath/workspace（若不存在则回退到 basePath）
 * /workspace/login-page → basePath/workspace/login-page（或 basePath/login-page）
 */
function resolvePath(basePath: string, reqPath: string): string | null {
  let rel = reqPath
  // 去掉 /workspace 前缀
  if (rel.startsWith('/workspace')) {
    rel = rel.slice('/workspace'.length)
  } else if (rel === '/') {
    rel = ''
  }

  // 优先使用 basePath/workspace，若不存在则回退到 basePath
  const wsSubPath = join(basePath, 'workspace')
  const root = existsSync(wsSubPath) ? wsSubPath : basePath
  const resolved = resolve(root, '.' + (rel || '/'))
  // 确保在 basePath 下
  if (!resolved.startsWith(basePath)) return null
  return resolved
}

// ===== 文件树遍历 =====

/**
 * 递归列出所有文件（相对路径，前缀 /workspace/）
 */
function walkFiles(dir: string, reqPath: string): string[] {
  const items: string[] = []
  const prefix = reqPath === '/workspace' ? '' : reqPath.replace('/workspace/', '')
  walk(dir, prefix, items)
  return items
}

function walk(dir: string, prefix: string, items: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const rel = prefix ? `${prefix}/${entry}` : entry
    if (statSync(full).isDirectory()) {
      walk(full, rel, items)
    } else {
      items.push('/workspace/' + rel)
    }
  }
}
