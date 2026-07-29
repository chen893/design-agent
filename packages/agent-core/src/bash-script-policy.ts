/**
 * Bash 中 node 官方脚本白名单。
 *
 * 策略：非 node 命令放行；一旦调用 node 跑脚本文件，
 * 只允许当前设计 Skill 的 script/ 下官方 .mjs（+ 可选 extraScriptDirs）。
 */
import { basename, isAbsolute, normalize, resolve, sep } from 'node:path'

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
const NODE_PRELOAD_RE = /\b(?:node|nodejs)\b[^;&|]*(?:^|\s)(?:-r|--require|--import|--loader|--experimental-loader)(?:\s|=|$)/i

function isPathInsideDir(filePath: string, dir: string): boolean {
  const resolvedFile = resolve(filePath)
  const resolvedDir = resolve(dir)
  return resolvedFile === resolvedDir || resolvedFile.startsWith(resolvedDir + sep)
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
  extraScriptDirs: readonly string[] = [],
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

  const scriptArgs = extractNodeScriptArgs(trimmed)
  if (scriptArgs.length === 0) {
    return { allow: true }
  }

  const matched: string[] = []
  const base = cwd && cwd.trim() ? cwd : process.cwd()
  const allowedDirs = [...extraScriptDirs]
  const allowedDirsHint = allowedDirs.join(' | ')

  for (const arg of scriptArgs) {
    const resolvedPath = isAbsolute(arg) ? resolve(normalize(arg)) : resolve(base, normalize(arg))
    const name = basename(resolvedPath) as AllowedSkillScript

    if (!ALLOWED_SKILL_SCRIPTS.includes(name)) {
      return {
        allow: false,
        reason: `node script not in allowlist: ${name} (allowed: ${ALLOWED_SKILL_SCRIPTS.join(', ')})`,
        matchedScripts: matched,
      }
    }

    const inside = allowedDirs.some((dir) => isPathInsideDir(resolvedPath, dir))
    if (!inside) {
      return {
        allow: false,
        reason: `node script must live under skill script dirs (${allowedDirsHint}); got ${resolvedPath}`,
        matchedScripts: matched,
      }
    }
    matched.push(name)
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
