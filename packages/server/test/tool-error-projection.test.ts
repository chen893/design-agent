import { describe, expect, it } from 'vitest'
import { messageForToolErrorCode, type ToolErrorCode } from '@design-agent/shared'
import {
  preferExplicitToolError,
  preferSpecificToolError,
  projectPublicToolError,
} from '../src/tool-error-projection.js'

describe('public tool error projection', () => {
  it.each([
    ['TOOL_RESOURCE_NOT_FOUND', 'ENOENT: no such file or directory'],
    ['TOOL_PATH_DENIED', 'Path is outside the workspace root'],
    ['TOOL_PERMISSION_DENIED', 'EACCES: permission denied'],
    ['TOOL_RESOURCE_EXISTS', 'EEXIST: resource already exists'],
    ['TOOL_INVALID_INPUT', 'Validation failed: missing required field'],
    ['TOOL_TIMEOUT', 'ETIMEDOUT: deadline exceeded'],
    ['TOOL_UNAVAILABLE', 'ECONNREFUSED: service unavailable'],
    ['TOOL_AUTHENTICATION_FAILED', 'HTTP 401: invalid api key'],
    ['TOOL_CONFIGURATION_REQUIRED', 'MINIMAX_API_KEY is not set'],
    ['TOOL_EXECUTION_FAILED', 'provider returned an unfamiliar failure'],
  ] satisfies Array<[ToolErrorCode, string]>)('classifies %s without exposing diagnostics', (code, raw) => {
    const secret = '/Users/chen/private/project.txt?token=provider-secret'
    const projected = projectPublicToolError({
      code: 'TOOL_EXECUTION_FAILED',
      message: `${raw}: ${secret}`,
      attempt: 2,
    })

    expect(projected).toEqual({
      v: 1,
      code,
      message: messageForToolErrorCode(code),
      attempt: 2,
    })
    expect(JSON.stringify(projected)).not.toContain('/Users/chen')
    expect(JSON.stringify(projected)).not.toContain('provider-secret')
    expect(JSON.stringify(projected)).not.toContain(raw)
  })

  it('preserves explicit policy codes instead of reclassifying their message', () => {
    expect(projectPublicToolError({
      code: 'TOOL_PATH_DENIED',
      message: 'ENOENT /Users/chen/private.txt',
    })).toEqual({
      v: 1,
      code: 'TOOL_PATH_DENIED',
      message: messageForToolErrorCode('TOOL_PATH_DENIED'),
    })
  })

  it('does not let a later generic error replace a concrete classification', () => {
    const specific = projectPublicToolError({
      code: 'TOOL_EXECUTION_FAILED',
      message: 'ENOENT',
      attempt: 1,
    })
    const generic = projectPublicToolError({
      code: 'TOOL_EXECUTION_FAILED',
      message: 'unknown failure',
      attempt: 2,
    })

    expect(preferSpecificToolError(specific, generic)).toEqual({
      ...specific,
      attempt: 2,
    })
  })

  it('keeps explicit policy errors authoritative over inferred classifications', () => {
    const inferred = projectPublicToolError({
      code: 'TOOL_EXECUTION_FAILED',
      message: 'ENOENT',
      attempt: 1,
    })
    const explicit = projectPublicToolError({
      code: 'TOOL_PATH_DENIED',
      message: 'private policy detail',
      attempt: 2,
    })

    expect(preferExplicitToolError(inferred, explicit)).toEqual(explicit)
    expect(preferSpecificToolError(explicit, inferred)).toEqual({
      ...explicit,
      // Attempt is monotonic metadata, even when a stale inferred part arrives
      // after an authoritative policy event.
      attempt: 2,
    })
  })
})
