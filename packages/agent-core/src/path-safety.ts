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

  if (!isContained(root, target)) {
    return { ok: false, error: `path escapes workspace: ${requestedPath}` }
  }
  if (opts?.mustExist && !existsSync(target)) {
    return { ok: false, error: `path does not exist: ${requestedPath}` }
  }

  let ancestor = target
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor)
    if (parent === ancestor) return { ok: false, error: `no existing path ancestor: ${requestedPath}` }
    ancestor = parent
  }

  let ancestorReal: string
  try {
    ancestorReal = realpathSync(ancestor)
  } catch (err) {
    return { ok: false, error: `cannot resolve path: ${(err as Error).message}` }
  }
  if (!isContained(rootReal, ancestorReal)) {
    return { ok: false, error: `path escapes workspace through symlink: ${requestedPath}` }
  }

  if (existsSync(target)) {
    const targetReal = realpathSync(target)
    if (!isContained(rootReal, targetReal)) {
      return { ok: false, error: `path escapes workspace through symlink: ${requestedPath}` }
    }
  }

  return { ok: true, path: target }
}
