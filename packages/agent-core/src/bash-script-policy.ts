/**
 * Bash 中 node 官方脚本白名单。
 *
 * 策略：非 node 命令放行；一旦调用 node 跑脚本文件，
 * 只允许 skills/solo-design/script/ 下的 4 个官方 .mjs。
 */
import { basename, isAbsolute, normalize, resolve, sep } from 'node:path'
import { SCRIPT_DIR } from './paths.js'

export const ALLOWED_SKILL_SCRIPTS = [
  'fill-html-head.mjs',
  'scan-design-directory.mjs',
  'validate-design-file.mjs',
  'check-skill-sync.mjs',
] as const

export type AllowedSkillScript = (typeof ALLOWED_SKILL_SCRIPTS)[number]

export type BashPermissionResult =
  | { allow: true; matchedScripts?: string[] }
  | { allow: false; reason: string; matchedScripts?: string[] }

/** 匹配 `node <path>` / `nodejs <path>`，忽略 `node -e` 等以 - 开头的 flag */
const NODE_SCRIPT_RE = /\b(?:node|nodejs)\s+((?!-)[^\s;&|]+)/gi

/** `node -e` / `node --eval` / `node -p` 等内联执行 */
const NODE_INLINE_RE = /\b(?:node|nodejs)\s+(?:-[ep]|--eval|--print)\b/i

function isPathInsideDir(filePath: string, dir: string): boolean {
  const resolvedFile = resolve(filePath)
  const resolvedDir = resolve(dir)
  return resolvedFile === resolvedDir || resolvedFile.startsWith(resolvedDir + sep)
}

/**
 * 从 Bash command 中提取所有 node 脚本路径参数（不含 flags）。
 */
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

/**
 * 判定 Bash 命令是否允许执行。
 * @param command Bash tool 的 command 字段
 * @param cwd 可选，用于解析相对路径（通常为 session workspace）
 */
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
    // 无 node 脚本调用（mkdir/cp/等）→ 放行
    return { allow: true }
  }

  const matched: string[] = []
  const base = cwd && cwd.trim() ? cwd : process.cwd()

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
    if (!isPathInsideDir(resolved, SCRIPT_DIR)) {
      return {
        allow: false,
        reason: `node script path outside SCRIPT_DIR: ${resolved} (expected under ${SCRIPT_DIR})`,
        matchedScripts: matched,
      }
    }
    matched.push(resolved)
  }

  return { allow: true, matchedScripts: matched }
}

/** 拒绝时统一日志格式，便于检索 */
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
