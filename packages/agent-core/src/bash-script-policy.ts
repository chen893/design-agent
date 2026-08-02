/**
 * Design Agent Bash 能力白名单。
 *
 * - 授权只读根内的非递归 ls
 * - workspace 内 mkdir
 * - 从授权只读根复制资产到 workspace
 * - 当前 Design Skill 的官方脚本（参数只能指向 workspace）
 *
 * 内容读取和递归发现仍走受路径闸门控制的 Read/Grep/Glob。
 */
import { basename, resolve } from 'node:path'
import { resolveReadablePath, resolveWorkspacePath } from './path-safety.js'

export const ALLOWED_SKILL_SCRIPTS = [
  'apply-theme-head.mjs',
  'scan-minimal.mjs',
] as const

export type AllowedSkillScript = (typeof ALLOWED_SKILL_SCRIPTS)[number]

export type BashPermissionResult =
  | { allow: true; matchedScripts?: string[] }
  | { allow: false; reason: string; matchedScripts?: string[] }

const NODE_INLINE_RE = /\b(?:node|nodejs)\s+(?:-[ep]|--eval|--print)\b/i
const NODE_PRELOAD_RE = /\b(?:node|nodejs)\b[^;&|]*(?:^|\s)(?:-r|--require|--import|--loader|--experimental-loader)(?:\s|=|$)/i

function hasUnsafeShellSyntax(command: string): boolean {
  let quote: "'" | '"' | null = null
  let escaped = false
  for (const char of command) {
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (quote === '"' && (char === '$' || char === '`')) return true
      if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (/[;&|<>`$~*?\[\]{}()\r\n]/.test(char)) return true
  }
  return escaped || quote !== null
}

function tokenizeShellSegment(segment: string): string[] | null {
  const tokens: string[] = []
  let token = ''
  let quote: "'" | '"' | null = null
  let escaped = false

  for (const char of segment) {
    if (escaped) {
      token += char
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (char === quote) quote = null
      else token += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (token) {
        tokens.push(token)
        token = ''
      }
      continue
    }
    token += char
  }

  if (escaped || quote) return null
  if (token) tokens.push(token)
  return tokens
}

export function extractNodeScriptArgs(command: string): string[] {
  const tokens = tokenizeShellSegment(command)
  return tokens && (tokens[0] === 'node' || tokens[0] === 'nodejs') && tokens[1]
    ? [tokens[1]]
    : []
}

function deny(reason: string, matchedScripts?: string[]): BashPermissionResult {
  return { allow: false, reason, ...(matchedScripts ? { matchedScripts } : {}) }
}

function nonOptionArgs(tokens: string[]): string[] {
  return tokens.filter((token) => !token.startsWith('-'))
}

function hasUnsupportedOptions(tokens: string[], allowed: ReadonlySet<string>): string | null {
  for (const token of tokens) {
    if (token.startsWith('-') && !allowed.has(token)) return token
  }
  return null
}

function unsupportedScriptOption(name: AllowedSkillScript, tokens: string[]): string | null {
  const allowed = name === 'apply-theme-head.mjs'
    ? /^(?:--replace-head|--charts|--(?:title|lang|prefix|theme)=.*)$/
    : /^(?:--expected-pages=\d+|--require-interactions=.+)$/
  return tokens.find((token) => token.startsWith('-') && !allowed.test(token)) ?? null
}

function validateMkdir(tokens: string[], workspacePath: string): BashPermissionResult {
  const unsupported = hasUnsupportedOptions(tokens.slice(1), new Set(['-p']))
  if (unsupported) return deny(`mkdir option not allowed: ${unsupported}`)
  const paths = nonOptionArgs(tokens.slice(1))
  if (paths.length === 0) return deny('mkdir requires at least one workspace path')
  for (const path of paths) {
    const resolved = resolveWorkspacePath(workspacePath, path)
    if (!resolved.ok) return deny(`mkdir denied: ${resolved.error}`)
  }
  return { allow: true }
}

function validateList(
  tokens: string[],
  workspacePath: string,
  allowedReadRoots: readonly string[],
): BashPermissionResult {
  const allowedLongOptions = new Set([
    '--all',
    '--almost-all',
    '--classify',
    '--color=never',
    '--directory',
    '--human-readable',
    '--long',
  ])
  for (const token of tokens.slice(1)) {
    if (!token.startsWith('-')) continue
    if (/^-[aAdFhl1]+$/.test(token) || allowedLongOptions.has(token)) continue
    return deny(`ls option not allowed: ${token}`)
  }

  const showsHidden = tokens.slice(1).some((token) => (
    token === '--all'
    || token === '--almost-all'
    || (/^-[a-zA-Z0-9]+$/.test(token) && /[aA]/.test(token.slice(1)))
  ))
  const paths = nonOptionArgs(tokens.slice(1))
  for (const path of paths.length > 0 ? paths : [workspacePath]) {
    const readable = resolveReadablePath(workspacePath, path, allowedReadRoots, {
      mustExist: true,
    })
    if (!readable.ok) return deny(`ls path denied: ${readable.error}`)
    if (showsHidden && resolve(readable.path) === resolve(workspacePath)) {
      return deny('ls hidden entries denied at workspace root because it contains Host runtime state; list a project subdirectory instead')
    }
  }
  return { allow: true }
}

function validateCopy(
  tokens: string[],
  workspacePath: string,
  allowedReadRoots: readonly string[],
): BashPermissionResult {
  const unsupported = hasUnsupportedOptions(tokens.slice(1), new Set(['-r', '-R']))
  if (unsupported) return deny(`cp option not allowed: ${unsupported}`)
  const paths = nonOptionArgs(tokens.slice(1))
  if (paths.length < 2) return deny('cp requires a source and workspace destination')
  const destination = paths.at(-1)!
  const writable = resolveWorkspacePath(workspacePath, destination)
  if (!writable.ok) return deny(`cp destination denied: ${writable.error}`)
  for (const source of paths.slice(0, -1)) {
    const readable = resolveReadablePath(workspacePath, source, allowedReadRoots, { mustExist: true })
    if (!readable.ok) return deny(`cp source denied: ${readable.error}`)
  }
  return { allow: true }
}

function validateNodeScript(
  tokens: string[],
  workspacePath: string,
  extraScriptDirs: readonly string[],
): BashPermissionResult {
  const scriptArg = tokens[1]
  if (!scriptArg || scriptArg.startsWith('-')) return deny('node requires an official skill script path')
  const script = resolveReadablePath(workspacePath, scriptArg, extraScriptDirs, { mustExist: true })
  if (!script.ok) return deny(`node script denied: ${script.error}`)

  const name = basename(script.path) as AllowedSkillScript
  if (!ALLOWED_SKILL_SCRIPTS.includes(name)) {
    return deny(`node script not in allowlist: ${name} (allowed: ${ALLOWED_SKILL_SCRIPTS.join(', ')})`)
  }

  const unsupported = unsupportedScriptOption(name, tokens.slice(2))
  if (unsupported) return deny(`${name} option not allowed: ${unsupported}`)

  const positional = nonOptionArgs(tokens.slice(2))
  const expectedPaths = name === 'apply-theme-head.mjs' ? 2 : 1
  if (positional.length !== expectedPaths) {
    return deny(`${name} requires exactly ${expectedPaths} workspace path argument(s)`)
  }
  for (let index = 0; index < positional.length; index++) {
    const resolved = resolveWorkspacePath(workspacePath, positional[index]!, {
      mustExist: name === 'scan-minimal.mjs' || index === 0,
    })
    if (!resolved.ok) return deny(`${name} argument denied: ${resolved.error}`)
  }
  return { allow: true, matchedScripts: [name] }
}

export function evaluateBashPermission(
  command: string,
  cwd: string = process.cwd(),
  extraScriptDirs: readonly string[] = [],
  allowedReadRoots: readonly string[] = [cwd, ...extraScriptDirs],
): BashPermissionResult {
  const trimmed = (command || '').trim()
  if (!trimmed) {
    return { allow: false, reason: 'empty Bash command' }
  }

  if (NODE_INLINE_RE.test(trimmed)) {
    return {
      allow: false,
      reason: 'inline node (-e/--eval/-p) is not allowed; use official skill scripts only',
    }
  }

  if (NODE_PRELOAD_RE.test(trimmed)) {
    return {
      allow: false,
      reason: 'node preload/import/loader flags are not allowed; use official skill scripts only',
    }
  }
  if (hasUnsafeShellSyntax(trimmed)) {
    return deny('shell operators, expansion, wildcards, and home-directory aliases are not allowed')
  }

  const tokens = tokenizeShellSegment(trimmed)
  if (!tokens || tokens.length === 0) return deny('unsupported shell quoting')

  switch (tokens[0]) {
    case 'ls':
      return validateList(tokens, cwd, allowedReadRoots)
    case 'mkdir':
      return validateMkdir(tokens, cwd)
    case 'cp':
      return validateCopy(tokens, cwd, allowedReadRoots)
    case 'node':
    case 'nodejs':
      return validateNodeScript(tokens, cwd, extraScriptDirs)
    default:
      return deny(
        `command not allowed in Design Agent Bash: ${tokens[0]}; `
        + 'use Read/Grep/Glob for inspection, mcp__host__validate_host_contract for project validation, '
        + 'or an official script from the active Design Skill',
      )
  }
}

export function logBashPermissionDenied(args: {
  sessionId?: string
  toolUseID?: string
  command: string
  reason: string
}): void {
  const cmdPreview = args.command.replace(/\s+/g, ' ').slice(0, 240)
  console.warn(
    `[agent:permission] DENY Bash`
    + (args.sessionId ? ` session=${args.sessionId}` : '')
    + (args.toolUseID ? ` toolUseID=${args.toolUseID}` : '')
    + ` reason=${args.reason}`
    + ` command=${JSON.stringify(cmdPreview)}`,
  )
}
