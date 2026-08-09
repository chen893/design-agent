import { lstatSync, realpathSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Router, type NextFunction, type Request, type Response } from 'express'
import {
  resolveDesignLibrary,
  type ResolvedDesignLibrary,
} from '@design-agent/agent-core'
import { UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY } from '../workspace-http-policy.js'

const DESIGN_LIBRARY_ASSET_MAX_AGE_MS = 60 * 60 * 1_000

interface DesignLibraryAssetRouterOptions {
  resolveLibrary?: (id: string) => ResolvedDesignLibrary | undefined
}

export function createDesignLibraryAssetsRouter(
  options: DesignLibraryAssetRouterOptions = {},
): Router {
  const router = Router()
  const resolveLibrary = options.resolveLibrary ?? resolveDesignLibrary

  router.get('/:libraryId/*', (request, response, next) => {
    const assetPath = resolveRegisteredAsset(
      request.params.libraryId,
      wildcardPath(request),
      resolveLibrary,
    )
    if (!assetPath) return next()

    response.type(extname(assetPath))
    response.set('X-Content-Type-Options', 'nosniff')
    if (response.get('Content-Type')?.toLowerCase().startsWith('text/html')) {
      response.set(
        'Content-Security-Policy',
        UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY,
      )
    }
    response.sendFile(assetPath, {
      cacheControl: true,
      dotfiles: 'deny',
      lastModified: true,
      maxAge: DESIGN_LIBRARY_ASSET_MAX_AGE_MS,
    }, (error) => finishSendFile(error, response, next))
  })

  return router
}

function resolveRegisteredAsset(
  libraryId: string,
  requestedPath: string,
  resolveLibrary: (id: string) => ResolvedDesignLibrary | undefined,
): string | undefined {
  if (!requestedPath || requestedPath.includes('\0')) return undefined

  let library: ResolvedDesignLibrary | undefined
  try {
    library = resolveLibrary(libraryId)
  } catch {
    return undefined
  }
  if (!library) return undefined

  const libraryRoot = resolve(library.path)
  const targetPath = resolve(libraryRoot, requestedPath)
  if (!isContained(libraryRoot, targetPath) || targetPath === libraryRoot) return undefined

  try {
    let currentPath = libraryRoot
    for (const segment of relative(libraryRoot, targetPath).split(sep)) {
      currentPath = join(currentPath, segment)
      if (lstatSync(currentPath).isSymbolicLink()) return undefined
    }

    const targetStat = lstatSync(targetPath)
    if (!targetStat.isFile()) return undefined

    const libraryRealPath = realpathSync(libraryRoot)
    const targetRealPath = realpathSync(targetPath)
    return isContained(libraryRealPath, targetRealPath) ? targetRealPath : undefined
  } catch {
    return undefined
  }
}

function wildcardPath(request: Request): string {
  const rawParams = request.params as unknown as Record<string, string | string[]>
  const wildcard = rawParams['0'] ?? rawParams['']
  return Array.isArray(wildcard) ? wildcard.join('/') : String(wildcard ?? '')
}

function isContained(root: string, target: string): boolean {
  const relativePath = relative(root, target)
  return relativePath === '' || (
    relativePath !== '..'
    && !relativePath.startsWith(`..${sep}`)
    && !isAbsolute(relativePath)
  )
}

function finishSendFile(
  error: Error & { status?: number } | undefined,
  response: Response,
  next: NextFunction,
): void {
  if (!error) return
  if (!response.headersSent && (error.status === 403 || error.status === 404)) {
    next()
    return
  }
  next(error)
}
