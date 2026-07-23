/**
 * Bash 中 node 官方脚本白名单。
 *
 * 策略：非 node 命令放行；一旦调用 node 跑脚本文件，
 * 只允许 active solo-prototype@* /script/ 下的官方 .mjs。
 */
import { basename, isAbsolute, normalize, resolve, sep } from 'node:path'
import { ALLOWED_SCRIPT_DIRS } from './paths.js'

export const ALLOWED_SKILL_SCRIPTS = [
  'apply-theme-head.mjs',
  'scan-minimal.mjs',
] as const

export type AllowedSkillScript = (typeof ALLOWED_SKILL_SCRIPTS)[number]

export type BashPermissionResult =
  | { allow: true; matchedScripts?: string[] }
  | { allow: false; reason: string; matchedScripts?: string[] }

const NODE_SCRIPT_RE = /\b(?:node|nodejs)\s+((?!-)[^\s;&|]+)/gi
const NODE_INLINE_RE = /\b(?:node|nodejs)\s+(?:-[ep]|--eval|--print)\b/i

function isPathInsideDir(filePath: string, dir: string): boolean {
  const resolvedFile = resolve(filePath)
  const resolvedDir = resolve(dir)
  return resolvedFile === resolvedDir || resolvedFile.startsWith(resolvedDir + sep)
}

function isPathInsideAnySkillScriptDir(filePath: string): boolean {
  return ALLOWED_SCRIPT_DIRS.some((dir) => isPathInsideDir(filePath, dir))
}

export function extractNodeScriptArgs(command: string): string[] {
  const out: string[] = []
  NODE_SCRIPT_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = NODE_SCRIPT_RE.exec(command)) !== null) {
    const arg = m[1]?.replace(/^['"]|['"]$/g, '')
    if (arg) out.push(arg)
  }
  return out
}

export function evaluateBashPermission(
  command: string,
  cwd?: string,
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

  const scriptArgs = extractNodeScriptArgs(trimmed)
  if (scriptArgs.length === 0) {
    return { allow: true }
  }

  const matched: string[] = []
  const base = cwd && cwd.trim() ? cwd : process.cwd()
  const allowedDirsHint = ALLOWED_SCRIPT_DIRS.join(' | ')

  for (const arg of scriptArgs) {
    const resolved = isAbsolute(arg) ? resolve(normalize(arg)) : resolve(base, normalize(arg))
    const name = basename(resolved) as AllowedSkillScript

    if (!ALLOWED_SKILL_SCRIPTS.includes(name)) {
      return {
        allow: false,
        reason: `node script not in allowlist: ${name} (allowed: ${ALLOWED_SKILL_SCRIPTS.join(', ')})`,
        matchedScripts: matched,
      }
    }
    if (!isPathInsideAnySkillScriptDir(resolved)) {
      return {
        allow: false,
        reason: `node script path outside skill script dirs: ${resolved} (expected under ${allowedDirsHint})`,
        matchedScripts: matched,
      }
    }
    matched.push(resolved)
  }

  return { allow: true, matchedScripts: matched }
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
