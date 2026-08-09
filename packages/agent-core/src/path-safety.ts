import { existsSync, realpathSync } from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'

/** Stable reason categories consumed by the Agent policy layer.
 *
 * The human-readable error remains diagnostic context for the provider. The
 * reason is the contract used to choose a public ToolErrorCode, so callers do
 * not have to parse filesystem wording (which varies by OS and Node version).
 */
export type PathSafetyFailureReason =
  | 'invalid_input'
  | 'not_found'
  | 'outside_scope'
  | 'permission'
  | 'io'

export type WorkspacePathResult =
  | { ok: true; path: string }
  | { ok: false; reason: PathSafetyFailureReason; error: string }

export type GlobPatternValidationResult =
  | { ok: true }
  | { ok: false; reason: Extract<PathSafetyFailureReason, 'invalid_input' | 'outside_scope'>; error: string }

/**
 * Validate every brace/extglob branch before the SDK expands it. The first
 * fragment may be an absolute pattern because its static root is checked with
 * realpath separately; absolute paths introduced by later branches cannot be.
 */
export function validateGlobPattern(pattern: string): GlobPatternValidationResult {
  const raw = pattern.trim()
  if (!raw) return { ok: false, reason: 'invalid_input', error: 'pattern is required' }
  if (raw.includes('\0')) {
    return { ok: false, reason: 'invalid_input', error: 'pattern contains a null byte' }
  }

  if (/[{,(|](?:[\\/]|[A-Za-z]:[\\/])/.test(raw)) {
    return {
      ok: false,
      reason: 'outside_scope',
      error: 'pattern contains an absolute alternative branch',
    }
  }

  // `[.][.]` is an explicit spelling of `..` accepted by common glob engines.
  const normalizedDots = raw.replace(/\[\.\]/g, '.')
  if (/(?:^|[\\/{,(|])\.\.(?=$|[\\/},)|])/.test(normalizedDots)) {
    return {
      ok: false,
      reason: 'outside_scope',
      error: 'pattern contains parent-directory traversal',
    }
  }
  return { ok: true }
}

function isContained(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

function canonicalPath(target: string): WorkspacePathResult {
  const ancestor = existingAncestor(target)
  if (!ancestor) {
    return { ok: false, reason: 'not_found', error: `no existing path ancestor: ${target}` }
  }
  try {
    const ancestorReal = realpathSync(ancestor)
    const suffix = relative(ancestor, target)
    return { ok: true, path: resolve(ancestorReal, suffix) }
  } catch (err) {
    return { ok: false, reason: 'io', error: `cannot resolve path: ${(err as Error).message}` }
  }
}

/**
 * Return a canonical relative path when target resolves inside root.
 *
 * macOS exposes the same temporary directory as both `/tmp` and
 * `/private/tmp`. Capability checks must compare the filesystem objects, not
 * reject a legitimate target because the model received the canonical alias.
 */
export function relativePathWithinRoot(rootPath: string, targetPath: string): string | null {
  const root = resolve(rootPath)
  if (!existsSync(root)) return null
  try {
    const rootReal = realpathSync(root)
    const target = canonicalPath(resolve(targetPath))
    if (!target.ok || !isContained(rootReal, target.path)) return null
    return relative(rootReal, target.path)
  } catch {
    return null
  }
}

function workspaceAlias(workspacePath: string, requestedPath: string): string {
  const normalized = requestedPath.replace(/\\/g, '/')
  if (normalized === '/workspace') return workspacePath
  if (normalized.startsWith('/workspace/')) {
    return resolve(workspacePath, normalized.slice('/workspace/'.length))
  }
  return requestedPath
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
  if (!raw) return { ok: false, reason: 'invalid_input', error: 'path is required' }

  const workspace = resolve(workspacePath)
  const aliased = workspaceAlias(workspace, raw)
  const target = isAbsolute(aliased) ? resolve(aliased) : resolve(workspace, aliased)
  const targetCanonical = canonicalPath(target)
  if (!targetCanonical.ok) return targetCanonical
  const roots = allowedRoots.map((root) => resolve(root))
  const missingLexicalRoot = roots.find(
    (root) => isContained(root, target) && !existsSync(root),
  )
  const allowedRoot = roots.find(
    (root) => existsSync(root) && relativePathWithinRoot(root, targetCanonical.path) !== null,
  )
  if (!allowedRoot) {
    if (missingLexicalRoot) {
      return {
        ok: false,
        reason: 'not_found',
        error: `allowed read root does not exist: ${missingLexicalRoot}`,
      }
    }
    return {
      ok: false,
      reason: 'outside_scope',
      error: `path is outside allowed read roots: ${requestedPath}`,
    }
  }
  if (opts?.mustExist && !existsSync(target)) {
    return { ok: false, reason: 'not_found', error: `path does not exist: ${requestedPath}` }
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
  if (!raw) return { ok: false, reason: 'invalid_input', error: 'path is required' }

  const root = resolve(workspacePath)
  if (!existsSync(root)) {
    return { ok: false, reason: 'not_found', error: `workspace does not exist: ${root}` }
  }
  const aliased = workspaceAlias(root, raw)
  const target = isAbsolute(aliased) ? resolve(aliased) : resolve(root, aliased)
  const targetCanonical = canonicalPath(target)
  if (!targetCanonical.ok) return targetCanonical
  if (relativePathWithinRoot(root, targetCanonical.path) === null) {
    return {
      ok: false,
      reason: 'outside_scope',
      error: `path escapes workspace through symlink: ${requestedPath}`,
    }
  }
  if (opts?.mustExist && !existsSync(target)) {
    return { ok: false, reason: 'not_found', error: `path does not exist: ${requestedPath}` }
  }

  return { ok: true, path: target }
}

export interface WorkspaceWritePolicy {
  mustExist?: boolean
  hostOwnedProjectAssetPaths?: readonly string[]
  allowedExtensions?: ReadonlySet<string>
  allowedRoots?: readonly string[]
}

/** Resolve a mutating target and enforce every Host-owned workspace boundary. */
export function resolveWorkspaceWritePath(
  workspacePath: string,
  requestedPath: string,
  policy: WorkspaceWritePolicy = {},
): WorkspacePathResult {
  const resolved = resolveWorkspacePath(workspacePath, requestedPath, {
    // Resolve the lexical/symlink boundary first. Host-owned targets must be
    // rejected even when a mutating tool is trying to create a new file; doing
    // the existence check first would leak a misleading "not found" result
    // and make the policy depend on whether the protected file exists yet.
    mustExist: false,
  })
  if (!resolved.ok) return resolved
  if (
    policy.allowedRoots
    && !policy.allowedRoots.some((root) => relativePathWithinRoot(root, resolved.path) !== null)
  ) {
    return {
      ok: false,
      reason: 'permission',
      error: 'target is outside the active Canvas generation manifest',
    }
  }
  if (isHostOwnedWorkspacePath(
    workspacePath,
    resolved.path,
    policy.hostOwnedProjectAssetPaths ?? [],
  )) {
    return { ok: false, reason: 'permission', error: 'target is owned by the Host runtime' }
  }
  if (policy.allowedExtensions) {
    const extension = extname(resolved.path).toLowerCase()
    if (!policy.allowedExtensions.has(extension)) {
      return {
        ok: false,
        reason: 'permission',
        error: `target extension is not allowed: ${extension || '(none)'}`,
      }
    }
  }
  if (policy.mustExist && !existsSync(resolved.path)) {
    return {
      ok: false,
      reason: 'not_found',
      error: `path does not exist: ${requestedPath}`,
    }
  }
  return resolved
}

export function isHostOwnedWorkspacePath(
  workspacePath: string,
  targetPath: string,
  projectAssetPaths: readonly string[],
): boolean {
  if (extname(targetPath).toLowerCase() === '.design') return true
  const relativeTarget = relativePathWithinRoot(workspacePath, targetPath)
  if (relativeTarget === null) return false
  const target = relativeTarget.split(sep).join('/')
  return projectAssetPaths.some((assetPath) => {
    const normalizedAsset = assetPath.replace(/\\/g, '/').replace(/^\.\//, '')
    return target === normalizedAsset || target.endsWith(`/${normalizedAsset}`)
  })
}
