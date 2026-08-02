import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

export type WorkspacePathResult =
  | { ok: true; path: string }
  | { ok: false; error: string }

function isContained(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

function workspaceAlias(workspacePath: string, requestedPath: string): string {
  const normalized = requestedPath.replace(/\\/g, '/')
  if (normalized === '/workspace') return workspacePath
  if (normalized.startsWith('/workspace/')) {
    return resolve(workspacePath, normalized.slice('/workspace/'.length))
  }
  return requestedPath
}

function isReservedWorkspacePath(workspacePath: string, target: string): boolean {
  return isContained(resolve(workspacePath, '.da'), target)
}

function reservedWorkspaceRealPath(workspacePath: string): string | null {
  const reserved = resolve(workspacePath, '.da')
  return existsSync(reserved) ? realpathSync(reserved) : null
}

function isReservedRealPath(reservedReal: string | null, targetReal: string): boolean {
  return reservedReal !== null && isContained(reservedReal, targetReal)
}

function existingAncestor(target: string): string | null {
  let ancestor = target
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor)
    if (parent === ancestor) return null
    ancestor = parent
  }
  return ancestor
}

/**
 * Resolve a model-supplied read path against an explicit capability set.
 * Relative paths belong to the session workspace. A path must be lexically
 * contained by one allowed root and must remain there after resolving symlinks.
 */
export function resolveReadablePath(
  workspacePath: string,
  requestedPath: string,
  allowedRoots: readonly string[],
  opts?: { mustExist?: boolean },
): WorkspacePathResult {
  const raw = requestedPath.trim()
  if (!raw) return { ok: false, error: 'path is required' }

  const workspace = resolve(workspacePath)
  const aliased = workspaceAlias(workspace, raw)
  const target = isAbsolute(aliased) ? resolve(aliased) : resolve(workspace, aliased)
  if (isReservedWorkspacePath(workspace, target)) {
    return { ok: false, error: `path is reserved for the host runtime: ${requestedPath}` }
  }
  const roots = allowedRoots.map((root) => resolve(root))
  const lexicalRoot = roots.find((root) => isContained(root, target))
  if (!lexicalRoot) {
    return { ok: false, error: `path is outside allowed read roots: ${requestedPath}` }
  }
  if (!existsSync(lexicalRoot)) {
    return { ok: false, error: `allowed read root does not exist: ${lexicalRoot}` }
  }
  if (opts?.mustExist && !existsSync(target)) {
    return { ok: false, error: `path does not exist: ${requestedPath}` }
  }

  const ancestor = existingAncestor(target)
  if (!ancestor) return { ok: false, error: `no existing path ancestor: ${requestedPath}` }

  try {
    const rootReal = realpathSync(lexicalRoot)
    const reservedReal = reservedWorkspaceRealPath(workspace)
    const ancestorReal = realpathSync(ancestor)
    if (isReservedRealPath(reservedReal, ancestorReal)) {
      return { ok: false, error: `path resolves into host runtime state: ${requestedPath}` }
    }
    if (!isContained(rootReal, ancestorReal)) {
      return { ok: false, error: `path escapes allowed read root through symlink: ${requestedPath}` }
    }
    if (existsSync(target)) {
      const targetReal = realpathSync(target)
      if (isReservedRealPath(reservedReal, targetReal)) {
        return { ok: false, error: `path resolves into host runtime state: ${requestedPath}` }
      }
      if (!isContained(rootReal, targetReal)) {
        return { ok: false, error: `path escapes allowed read root through symlink: ${requestedPath}` }
      }
    }
  } catch (err) {
    return { ok: false, error: `cannot resolve path: ${(err as Error).message}` }
  }

  return { ok: true, path: target }
}

/** Resolve a model-supplied path while enforcing lexical and symlink containment. */
export function resolveWorkspacePath(
  workspacePath: string,
  requestedPath: string,
  opts?: { mustExist?: boolean },
): WorkspacePathResult {
  const raw = requestedPath.trim()
  if (!raw) return { ok: false, error: 'path is required' }

  const root = resolve(workspacePath)
  if (!existsSync(root)) return { ok: false, error: `workspace does not exist: ${root}` }
  const rootReal = realpathSync(root)
  const aliased = workspaceAlias(root, raw)
  const target = isAbsolute(aliased) ? resolve(aliased) : resolve(root, aliased)

  if (isReservedWorkspacePath(root, target)) {
    return { ok: false, error: `path is reserved for the host runtime: ${requestedPath}` }
  }

  if (!isContained(root, target)) {
    return { ok: false, error: `path escapes workspace: ${requestedPath}` }
  }
  if (opts?.mustExist && !existsSync(target)) {
    return { ok: false, error: `path does not exist: ${requestedPath}` }
  }

  const ancestor = existingAncestor(target)
  if (!ancestor) return { ok: false, error: `no existing path ancestor: ${requestedPath}` }

  let ancestorReal: string
  let reservedReal: string | null
  try {
    ancestorReal = realpathSync(ancestor)
    reservedReal = reservedWorkspaceRealPath(root)
  } catch (err) {
    return { ok: false, error: `cannot resolve path: ${(err as Error).message}` }
  }
  if (isReservedRealPath(reservedReal, ancestorReal)) {
    return { ok: false, error: `path resolves into host runtime state: ${requestedPath}` }
  }
  if (!isContained(rootReal, ancestorReal)) {
    return { ok: false, error: `path escapes workspace through symlink: ${requestedPath}` }
  }

  if (existsSync(target)) {
    const targetReal = realpathSync(target)
    if (isReservedRealPath(reservedReal, targetReal)) {
      return { ok: false, error: `path resolves into host runtime state: ${requestedPath}` }
    }
    if (!isContained(rootReal, targetReal)) {
      return { ok: false, error: `path escapes workspace through symlink: ${requestedPath}` }
    }
  }

  return { ok: true, path: target }
}
