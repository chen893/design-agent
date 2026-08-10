import type { ToolErrorCode } from '@design-agent/shared'
import { isAbsolute, resolve } from 'node:path'
import {
  resolveReadablePath,
  resolveWorkspaceWritePath,
  validateGlobPattern,
  type PathSafetyFailureReason,
} from './path-safety.js'

export interface ToolAccessPolicy {
  workspacePath: string
  allowedReadRoots: readonly string[]
  allowedToolNames?: ReadonlySet<string>
  hostOwnedProjectAssetPaths?: readonly string[]
  allowedWriteRoots?: () => readonly string[]
}

export type ToolAccessDecision =
  | { action: 'allow'; updatedInput: Record<string, unknown> }
  | { action: 'deny'; code: ToolErrorCode; message: string }
  | { action: 'prompt' }

const TOOL_ERROR_CODE_BY_PATH_REASON: Record<PathSafetyFailureReason, ToolErrorCode> = {
  invalid_input: 'TOOL_INVALID_INPUT',
  not_found: 'TOOL_RESOURCE_NOT_FOUND',
  outside_scope: 'TOOL_PATH_DENIED',
  permission: 'TOOL_PERMISSION_DENIED',
  io: 'TOOL_EXECUTION_FAILED',
}

export function evaluateToolAccess(
  toolName: string,
  input: Record<string, unknown>,
  policy: ToolAccessPolicy,
): ToolAccessDecision {
  const {
    workspacePath,
    allowedReadRoots,
    allowedToolNames = new Set<string>(),
    hostOwnedProjectAssetPaths = [],
    allowedWriteRoots,
  } = policy

  if (!allowedToolNames.has(toolName)) {
    return {
      action: 'deny',
      code: 'TOOL_PERMISSION_DENIED',
      message: `${toolName} denied: tool is not available for this task kind`,
    }
  }

  if (toolName === 'AskUserQuestion') return { action: 'prompt' }

  if (toolName === 'Read' || toolName === 'Grep' || toolName === 'Glob') {
    const pathKey = toolName === 'Read' ? 'file_path' : 'path'
    const normalizedInput = toolName === 'Read' && input.pages === ''
      ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'pages'))
      : input
    const suppliedPath = normalizedInput[pathKey]
    if (toolName === 'Read' && typeof suppliedPath !== 'string') {
      return {
        action: 'deny',
        code: 'TOOL_INVALID_INPUT',
        message: 'Read denied: file_path is required',
      }
    }
    if (suppliedPath !== undefined && typeof suppliedPath !== 'string') {
      return {
        action: 'deny',
        code: 'TOOL_INVALID_INPUT',
        message: `${toolName} denied: ${pathKey} must be a string`,
      }
    }
    const requestedPath = typeof suppliedPath === 'string' ? suppliedPath : workspacePath
    if (toolName === 'Grep') {
      if (typeof normalizedInput.pattern !== 'string' || !normalizedInput.pattern.trim()) {
        return {
          action: 'deny',
          code: 'TOOL_INVALID_INPUT',
          message: 'Grep denied: pattern is required',
        }
      }
    }
    const base = resolveReadablePath(workspacePath, requestedPath, allowedReadRoots, {
      mustExist: true,
    })
    if (!base.ok) return denyForPathFailure(toolName, base)

    if (toolName === 'Glob') {
      const pattern = normalizedInput.pattern
      if (typeof pattern !== 'string' || !pattern.trim()) {
        return {
          action: 'deny',
          code: 'TOOL_INVALID_INPUT',
          message: 'Glob denied: pattern is required',
        }
      }
      const patternValidation = validateGlobPattern(pattern)
      if (!patternValidation.ok) return denyForPathFailure('Glob', patternValidation)
      const firstMagic = pattern.search(/[*?[{(]/)
      const fixedPart = firstMagic < 0 ? pattern : pattern.slice(0, firstMagic)
      const staticPart = firstMagic < 0
        ? fixedPart
        : fixedPart.slice(0, fixedPart.lastIndexOf('/') + 1)
      const patternRoot = staticPart
        ? (isAbsolute(staticPart) ? staticPart : resolve(base.path, staticPart))
        : base.path
      const resolvedPatternRoot = resolveReadablePath(
        workspacePath,
        patternRoot,
        allowedReadRoots,
        { mustExist: true },
      )
      if (!resolvedPatternRoot.ok) return denyForPathFailure('Glob', resolvedPatternRoot)
    }
    return {
      action: 'allow',
      updatedInput: typeof normalizedInput[pathKey] === 'string'
        ? { ...normalizedInput, [pathKey]: base.path }
        : normalizedInput,
    }
  }

  if (toolName === 'Write' || toolName === 'Edit') {
    const requestedPath = typeof input.file_path === 'string' ? input.file_path : ''
    const resolved = resolveWorkspaceWritePath(workspacePath, requestedPath, {
      mustExist: toolName === 'Edit',
      hostOwnedProjectAssetPaths,
      allowedRoots: allowedWriteRoots?.(),
    })
    if (!resolved.ok) return denyForPathFailure(toolName, resolved)
    return { action: 'allow', updatedInput: { ...input, file_path: resolved.path } }
  }

  return { action: 'allow', updatedInput: input }
}

function denyForPathFailure(
  toolName: string,
  failure: { reason: PathSafetyFailureReason; error: string },
): Extract<ToolAccessDecision, { action: 'deny' }> {
  return {
    action: 'deny',
    code: TOOL_ERROR_CODE_BY_PATH_REASON[failure.reason],
    message: `${toolName} denied: ${failure.error}`,
  }
}
