import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Path resolution anchored to this package file location — not process.cwd().
 *
 * Layout:
 *   <repo>/
 *     packages/agent-core/src/paths.ts  ← here
 *     skills/solo-design/
 *     skills/solo-prototype/
 *     .data/sessions/...
 */

const __filename = fileURLToPath(import.meta.url)
/** packages/agent-core/src → packages/agent-core → packages → repo */
export const REPO_ROOT = resolve(dirname(__filename), '../../..')

export const SOLO_DESIGN_SKILL_DIR = join(REPO_ROOT, 'skills', 'solo-design')
export const SOLO_PROTOTYPE_SKILL_DIR = join(REPO_ROOT, 'skills', 'solo-prototype')
/** @deprecated solo-design scripts; prefer PROTOTYPE_SCRIPT_DIR */
export const SCRIPT_DIR = join(SOLO_DESIGN_SKILL_DIR, 'script')
export const PROTOTYPE_SCRIPT_DIR = join(SOLO_PROTOTYPE_SKILL_DIR, 'script')

/** Official skill script roots allowed by bash permission gate */
export const ALLOWED_SCRIPT_DIRS = [PROTOTYPE_SCRIPT_DIR] as const

/** 仓库内 bundled 资源根：默认提供的设计库、icon、模板等（git 共享） */
export const ASSETS_DIR = join(REPO_ROOT, 'assets')
/** bundled 设计系统库的物理位置（仓库内、可 git 共享） */
export const BUNDLED_DESIGN_LIBRARIES_DIR = join(ASSETS_DIR, 'design-libraries')

/** Project-level .claude (SDK settings / installed skills). Still local-only / gitignored. */
export const PROJECT_CLAUDE_DIR = join(REPO_ROOT, '.claude')
export const PROJECT_SKILLS_DIR = join(PROJECT_CLAUDE_DIR, 'skills')
export const PROJECT_SETTINGS_PATH = join(PROJECT_CLAUDE_DIR, 'settings.json')
/** SDK Skill 工具发现路径：.claude/skills/solo-prototype → skills/solo-prototype */
export const SOLO_PROTOTYPE_SKILL_LINK = join(PROJECT_SKILLS_DIR, 'solo-prototype')

/** Alias kept for callers that used PROJECT_ROOT */
export const PROJECT_ROOT = REPO_ROOT

export function getDataRoot(): string {
  const fromEnv = process.env.DESIGN_AGENT_DATA_ROOT
  if (fromEnv && fromEnv.trim()) return resolve(fromEnv.trim())
  return join(REPO_ROOT, '.data')
}

export function getSessionsRoot(): string {
  return join(getDataRoot(), 'sessions')
}

export function getDesignLibrariesRoot(): string {
  if (process.env.DESIGN_LIBRARIES_ROOT?.trim()) {
    return resolve(process.env.DESIGN_LIBRARIES_ROOT.trim())
  }
  return BUNDLED_DESIGN_LIBRARIES_DIR
}

/** @deprecated prefer getDataRoot() — value snapshot at first access for compat */
export const DATA_ROOT = getDataRoot()
/** @deprecated prefer getSessionsRoot() */
export const SESSIONS_ROOT = getSessionsRoot()
/** @deprecated prefer getDesignLibrariesRoot() */
export const DESIGN_LIBRARIES_ROOT = getDesignLibrariesRoot()

/**
 * Ensure SDK can discover vendored solo-prototype via Skill tool.
 * Creates `.claude/skills/solo-prototype` → `../../skills/solo-prototype` (relative symlink).
 */
export function ensureSoloPrototypeSkillLink(): void {
  if (!existsSync(SOLO_PROTOTYPE_SKILL_DIR)) {
    console.warn(`[paths] solo-prototype skill missing: ${SOLO_PROTOTYPE_SKILL_DIR}`)
    return
  }
  if (!existsSync(PROJECT_SKILLS_DIR)) {
    mkdirSync(PROJECT_SKILLS_DIR, { recursive: true })
  }

  const linkPath = SOLO_PROTOTYPE_SKILL_LINK
  const targetAbs = resolve(SOLO_PROTOTYPE_SKILL_DIR)
  const desiredRel = relative(PROJECT_SKILLS_DIR, SOLO_PROTOTYPE_SKILL_DIR) || '.'

  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink()) {
      const current = readlinkSync(linkPath)
      const currentAbs = resolve(PROJECT_SKILLS_DIR, current)
      if (currentAbs === targetAbs) return
      unlinkSync(linkPath)
    } else if (st.isDirectory() || st.isFile()) {
      // Real install / copy — leave alone; Skill tool can still load it.
      console.warn(
        `[paths] ${linkPath} exists and is not a symlink; leave as-is (SDK will use this copy)`,
      )
      return
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') throw err
  }

  symlinkSync(desiredRel, linkPath)
  console.log(`[paths] linked ${linkPath} → ${desiredRel}`)
}

export function ensureDataRoot(): void {
  // 注意：getDesignLibrariesRoot() 可能指向仓库 bundled assets（git 共享），
  // 这里不自动 mkdir，避免意外在仓库里创建空目录。bundled 缺失即视为环境问题。
  for (const dir of [getDataRoot(), getSessionsRoot()]) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
      console.log(`[paths] created ${dir}`)
    }
  }
  if (!existsSync(getDesignLibrariesRoot())) {
    console.warn(`[paths] design libraries root missing: ${getDesignLibrariesRoot()}`)
  }
  ensureSoloPrototypeSkillLink()
}

export function sessionDir(sessionId: string): string {
  return join(getSessionsRoot(), sessionId)
}

export function sessionWorkspacePath(sessionId: string): string {
  return join(sessionDir(sessionId), 'workspace')
}

export function ensureSessionWorkspace(sessionId: string): string {
  const p = sessionWorkspacePath(sessionId)
  if (!existsSync(p)) {
    mkdirSync(p, { recursive: true })
  }
  return p
}

/** @deprecated use ensureDataRoot */
export function ensureWorkspaceRoot(): void {
  ensureDataRoot()
}

/** @deprecated use getSessionsRoot / sessionWorkspacePath */
export const WORKSPACE_ROOT = SESSIONS_ROOT

/** @deprecated use SOLO_PROTOTYPE_SKILL_DIR */
export const SKILL_ROOT = SOLO_PROTOTYPE_SKILL_DIR
