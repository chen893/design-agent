import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { relativePathWithinRoot } from '@design-agent/agent-core'
import {
  AppErrorCodeSchema,
  PartSchema,
  PUBLIC_TOOL_INPUT_KEYS,
  PublicToolInputSchema,
  RUNTIME_PROTOCOL_LIMITS,
  messageForCode,
  type AgentEvent,
  type AgentPart,
  type Part,
} from '@design-agent/shared'
import { projectPublicToolError } from './tool-error-projection.js'

const PUBLIC_TOOL_PATH_KEYS = new Set(['file_path', 'path', 'output_path'])

export function sanitizeAgentEvent(event: AgentEvent): unknown {
  if (event.type !== 'error') return event
  const rawError = event.data.error as unknown
  if (!rawError || typeof rawError !== 'object') return event
  const error = rawError as Record<string, unknown>
  if (event.data.scope === 'tool') {
    return {
      type: 'error',
      data: {
        scope: 'tool',
        toolUseId: event.data.toolUseId,
        error: projectPublicToolError(error),
      },
    }
  }
  const code = AppErrorCodeSchema.parse(error.code)
  return {
    type: 'error',
    data: {
      scope: 'run',
      error: { v: 1, code, message: messageForCode(code) },
    },
  }
}

export function projectAgentPart(part: AgentPart, workspacePath: string): Part {
  if (part.type !== 'tool') return PartSchema.parse(part)
  const input = projectToolInput(part.state.input, workspacePath)
  const base = {
    id: part.id,
    type: part.type,
    toolUseId: part.toolUseId,
    name: part.name,
    ...(part.parentToolUseId !== undefined
      ? { parentToolUseId: part.parentToolUseId }
      : {}),
  }
  if (part.state.status === 'pending' || part.state.status === 'stopped') {
    return PartSchema.parse({ ...base, state: { status: part.state.status, input } })
  }
  if (part.state.status === 'running') {
    return PartSchema.parse({
      ...base,
      state: {
        status: part.state.status,
        input,
        ...(part.state.progress
          ? {
              progress: sanitizePublicToolText(
                part.state.progress,
                workspacePath,
                RUNTIME_PROTOCOL_LIMITS.toolProgressCharacters,
              ),
            }
          : {}),
      },
    })
  }
  if (part.state.status === 'error') {
    const error = projectPublicToolError({
      code: 'TOOL_EXECUTION_FAILED',
      message: part.state.error,
      attempt: part.state.attempt,
    })
    return PartSchema.parse({
      ...base,
      state: {
        status: part.state.status,
        input,
        code: error.code,
        error: error.message,
        ...(error.attempt !== undefined ? { attempt: error.attempt } : {}),
      },
    })
  }
  const output = publicToolOutput(part.name, part.state.output)
  return PartSchema.parse({
    ...base,
    state: {
      status: part.state.status,
      input,
      ...(output ? { output } : {}),
    },
  })
}

function projectToolInput(
  input: Record<string, unknown>,
  workspacePath: string,
): Record<string, string | number | boolean | null> {
  const projected: Record<string, string | number | boolean | null> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!PUBLIC_TOOL_INPUT_KEYS.has(key)) continue
    if (typeof value === 'string') {
      const publicValue = PUBLIC_TOOL_PATH_KEYS.has(key)
        ? publicToolPath(value, workspacePath)
        : sanitizePublicToolText(
            value,
            workspacePath,
            RUNTIME_PROTOCOL_LIMITS.toolInputTextCharacters,
          )
      if (publicValue) projected[key] = publicValue
      continue
    }
    if (typeof value === 'number' && Number.isFinite(value)) projected[key] = value
    else if (typeof value === 'boolean' || value === null) projected[key] = value
  }
  return PublicToolInputSchema.parse(projected)
}

function publicToolPath(value: string, workspacePath: string): string | undefined {
  const requested = value.trim()
  if (!requested) return undefined
  const normalized = requested.replace(/\\/g, '/')
  if (normalized === '/workspace' || normalized.startsWith('/workspace/')) {
    const segments = normalized.split('/')
    if (segments.some((segment) => segment === '..')) return undefined
    return normalized.slice(0, RUNTIME_PROTOCOL_LIMITS.toolInputTextCharacters)
  }
  if (!isAbsolute(requested)) {
    return sanitizePublicToolText(
      normalized,
      workspacePath,
      RUNTIME_PROTOCOL_LIMITS.toolInputTextCharacters,
    )
  }
  const workspace = resolve(workspacePath)
  const target = resolve(requested)
  const rel = relativePublicWorkspacePath(workspace, target)
  if (rel === null) return undefined
  const suffix = rel.split(sep).join('/')
  return suffix ? `/workspace/${suffix}` : '/workspace'
}

function relativePublicWorkspacePath(workspace: string, target: string): string | null {
  if (existsSync(workspace)) return relativePathWithinRoot(workspace, target)

  // Historical projections can outlive their workspace. In that case there
  // is no filesystem object to canonicalize, so retain only strict lexical
  // descendants and never expose the original absolute path.
  const rel = relative(workspace, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
    ? rel
    : null
}

export function sanitizePublicToolText(
  value: string,
  workspacePath: string,
  limit: number,
): string {
  const workspace = resolve(workspacePath).replace(/\\/g, '/')
  let text = value.replace(/\\/g, '/')

  // Plain-text fields carry user/model prose, not path semantics. Only redact
  // unambiguous local-path forms here; typed path fields use publicToolPath().
  const protectedValues: string[] = []
  const protect = (replacement: string): string => {
    const token = `\u0000PUBLIC_TOOL_VALUE_${protectedValues.length}\u0000`
    protectedValues.push(replacement)
    return token
  }
  text = text
    .replace(/(?<![A-Za-z0-9_])file:\/\/[^\s"'`<>]*/gi, () => protect('[path]'))
    .replace(/\bhttps?:\/\/[^\s"'`<>]*/gi, (url) => protect(url))
  if (workspace !== '/') text = replaceWorkspaceRoot(text, workspace)

  text = text
    .replace(/(?<![A-Za-z0-9_])(?:[A-Za-z]:\/|\/\/)[^\s"'`<>\]}),;!?]*/g, '[path]')

  return text
    .replace(/\[\[path\]\]/g, '[path]')
    .replace(/\u0000PUBLIC_TOOL_VALUE_(\d+)\u0000/g, (_token, index: string) => (
      protectedValues[Number(index)] ?? '[path]'
    ))
    .trim()
    .slice(0, limit)
}

function replaceWorkspaceRoot(value: string, workspace: string): string {
  let result = ''
  let cursor = 0
  while (cursor < value.length) {
    const index = value.indexOf(workspace, cursor)
    if (index < 0) return result + value.slice(cursor)
    const prefix = value[index - 1]
    const suffix = value[index + workspace.length]
    const embeddedInToken = prefix !== undefined && /[A-Za-z0-9_./]/.test(prefix)
    const extendsPathSegment = suffix !== undefined
      && suffix !== '/'
      && !/[\s"'`<>\]}),;!?！？；，。]/u.test(suffix)
    if (embeddedInToken || extendsPathSegment) {
      result += value.slice(cursor, index + workspace.length)
      cursor = index + workspace.length
      continue
    }
    result += `${value.slice(cursor, index)}/workspace`
    cursor = index + workspace.length
  }
  return result
}

function publicToolOutput(toolName: string, output: unknown): string | undefined {
  if (toolName !== 'TaskCreate') return undefined
  const text = typeof output === 'string' ? output : ''
  const match = text.match(/Task\s*#(\d+)/i) || text.match(/#(\d+)/)
  return match?.[1]
    ? `Task #${match[1]}`.slice(0, RUNTIME_PROTOCOL_LIMITS.toolOutputSummaryCharacters)
    : undefined
}
