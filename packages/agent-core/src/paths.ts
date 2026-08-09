import {
  existsSync,
  mkdirSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Path resolution anchored to this package file location — not process.cwd().
 *
 * Layout:
 *   <repo>/
 *     packages/agent-core/src/paths.ts  ← here
 *     skills/<builtin-design-skill>/
 *     .data/sessions/...
 */

const __filename = fileURLToPath(import.meta.url)
/** packages/agent-core/src → packages/agent-core → packages → repo */
export const REPO_ROOT = resolve(dirname(__filename), '../../..')

export const SKILLS_DIR = join(REPO_ROOT, 'skills')

/** 仓库内 bundled 资源根：默认提供的设计库、icon、模板等（git 共享） */
export const ASSETS_DIR = join(REPO_ROOT, 'assets')
/** bundled 设计系统库的物理位置（仓库内、可 git 共享） */
export const BUNDLED_DESIGN_LIBRARIES_DIR = join(ASSETS_DIR, 'design-libraries')

/** Project-level SDK settings and Provider-owned conversation data. */
export const PROJECT_CLAUDE_DIR = join(REPO_ROOT, '.claude')
export const PROJECT_SETTINGS_PATH = join(PROJECT_CLAUDE_DIR, 'settings.json')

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

/** 用户自定义设计 Skill 根目录：`$DATA_ROOT/design-skills/<id>/` */
export function getUserDesignSkillsRoot(): string {
  return join(getDataRoot(), 'design-skills')
}

export function ensureDataRoot(): void {
  // 注意：getDesignLibrariesRoot() 可能指向仓库 bundled assets（git 共享），
  // 这里不自动 mkdir，避免意外在仓库里创建空目录。bundled 缺失即视为环境问题。
  for (const dir of [getDataRoot(), getSessionsRoot(), getUserDesignSkillsRoot()]) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
      console.log(`[paths] created ${dir}`)
    }
  }
  if (!existsSync(getDesignLibrariesRoot())) {
    console.warn(`[paths] design libraries root missing: ${getDesignLibrariesRoot()}`)
  }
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
