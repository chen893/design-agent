import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Path resolution anchored to this package file location — not process.cwd().
 *
 * Layout:
 *   <repo>/
 *     packages/agent-core/src/paths.ts  ← here
 *     skills/solo-design/               (legacy; never active)
 *     skills/solo-prototype@0.1/        (versioned; scan picks latest)
 *     skills/solo-prototype@0.2/
 *     skills/solo-prototype@0.3/
 *     skills/solo-prototype@0.4/
 *     skills/solo-prototype@0.5/        (latest wins by semver)
 *     .claude/skills/solo-prototype → ../../skills/solo-prototype@<latest>
 *     .data/sessions/...
 */

const __filename = fileURLToPath(import.meta.url)
/** packages/agent-core/src → packages/agent-core → packages → repo */
export const REPO_ROOT = resolve(dirname(__filename), '../../..')

export const SKILLS_DIR = join(REPO_ROOT, 'skills')
export const SOLO_DESIGN_SKILL_DIR = join(SKILLS_DIR, 'solo-design')

/** Folder name: solo-prototype@MAJOR.MINOR[.PATCH] */
export const SOLO_PROTOTYPE_DIR_RE = /^solo-prototype@(\d+\.\d+(?:\.\d+)?)$/

export type SoloPrototypeVersion = {
  version: string
  dirName: string
  dir: string
}

/** Compare numeric semver segments (0.11 > 0.2 > 0.1). Missing patch = 0. */
export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10))
  const pb = b.split('.').map((n) => Number.parseInt(n, 10))
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

export function parseSoloPrototypeDirName(dirName: string): string | null {
  const m = SOLO_PROTOTYPE_DIR_RE.exec(dirName)
  return m ? m[1]! : null
}

/**
 * List versioned solo-prototype dirs under skills/.
 * Bare `skills/solo-prototype/` is ignored (and warned).
 */
export function listSoloPrototypeVersions(skillsDir: string = SKILLS_DIR): SoloPrototypeVersion[] {
  if (!existsSync(skillsDir)) return []

  const bare = join(skillsDir, 'solo-prototype')
  if (existsSync(bare)) {
    console.warn(
      `[paths] ignoring unversioned ${bare}; use solo-prototype@MAJOR.MINOR (e.g. solo-prototype@0.1)`,
    )
  }

  const out: SoloPrototypeVersion[] = []
  for (const name of readdirSync(skillsDir)) {
    const version = parseSoloPrototypeDirName(name)
    if (!version) continue
    const dir = join(skillsDir, name)
    try {
      if (!lstatSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    out.push({ version, dirName: name, dir })
  }
  out.sort((a, b) => compareSemver(a.version, b.version))
  return out
}

/**
 * Pick the highest semver solo-prototype@* directory.
 * Throws if none found — no fallback to legacy unversioned paths.
 */
export function resolveActiveSoloPrototype(skillsDir: string = SKILLS_DIR): SoloPrototypeVersion {
  const versions = listSoloPrototypeVersions(skillsDir)
  if (versions.length === 0) {
    throw new Error(
      `[paths] no solo-prototype@* skill under ${skillsDir}; expected e.g. solo-prototype@0.1`,
    )
  }
  return versions[versions.length - 1]!
}

/** @deprecated solo-design scripts; prefer PROTOTYPE_SCRIPT_DIR */
export const SCRIPT_DIR = join(SOLO_DESIGN_SKILL_DIR, 'script')

/**
 * Live bindings — refreshed by `refreshActiveSoloPrototype()` / `ensureSoloPrototypeSkillLink()`.
 * Do not treat as frozen at process start: a long-lived server must re-scan when new
 * `solo-prototype@*` dirs appear, otherwise it keeps pinning an old version and may
 * rewrite `.claude/skills/solo-prototype` back to that stale target.
 */
export let SOLO_PROTOTYPE_VERSION = '0.0'
export let SOLO_PROTOTYPE_SKILL_DIR = SKILLS_DIR
export let PROTOTYPE_SCRIPT_DIR = join(SKILLS_DIR, 'script')
/** Official skill script roots allowed by bash permission gate (active version only) */
export let ALLOWED_SCRIPT_DIRS: readonly string[] = [PROTOTYPE_SCRIPT_DIR]
/** @deprecated use SOLO_PROTOTYPE_SKILL_DIR */
export let SKILL_ROOT = SOLO_PROTOTYPE_SKILL_DIR

/** Re-scan skills/ and update live path bindings to the latest solo-prototype@*. */
export function refreshActiveSoloPrototype(skillsDir: string = SKILLS_DIR): SoloPrototypeVersion {
  const active = resolveActiveSoloPrototype(skillsDir)
  SOLO_PROTOTYPE_VERSION = active.version
  SOLO_PROTOTYPE_SKILL_DIR = active.dir
  PROTOTYPE_SCRIPT_DIR = join(active.dir, 'script')
  ALLOWED_SCRIPT_DIRS = [PROTOTYPE_SCRIPT_DIR]
  SKILL_ROOT = active.dir
  return active
}

// Initial resolve (throws if no versioned skill on disk)
refreshActiveSoloPrototype()

/** 仓库内 bundled 资源根：默认提供的设计库、icon、模板等（git 共享） */
export const ASSETS_DIR = join(REPO_ROOT, 'assets')
/** bundled 设计系统库的物理位置（仓库内、可 git 共享） */
export const BUNDLED_DESIGN_LIBRARIES_DIR = join(ASSETS_DIR, 'design-libraries')

/** Project-level .claude (SDK settings / installed skills). Still local-only / gitignored. */
export const PROJECT_CLAUDE_DIR = join(REPO_ROOT, '.claude')
export const PROJECT_SKILLS_DIR = join(PROJECT_CLAUDE_DIR, 'skills')
export const PROJECT_SETTINGS_PATH = join(PROJECT_CLAUDE_DIR, 'settings.json')
/** SDK Skill 工具发现路径：稳定名 solo-prototype → 最新 solo-prototype@* */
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

/** 用户自定义设计 Skill 根目录：`$DATA_ROOT/design-skills/<id>/` */
export function getUserDesignSkillsRoot(): string {
  return join(getDataRoot(), 'design-skills')
}

/** @deprecated prefer getDataRoot() — value snapshot at first access for compat */
export const DATA_ROOT = getDataRoot()
/** @deprecated prefer getSessionsRoot() */
export const SESSIONS_ROOT = getSessionsRoot()
/** @deprecated prefer getDesignLibrariesRoot() */
export const DESIGN_LIBRARIES_ROOT = getDesignLibrariesRoot()

/**
 * Ensure SDK can discover the latest solo-prototype via Skill tool.
 * Always re-scans skills/ first, then creates/repairs
 * `.claude/skills/solo-prototype` → `../../skills/solo-prototype@<latest>`.
 * Non-symlink copies at the link path are removed so stale installs cannot shadow the scan.
 */
export function ensureSoloPrototypeSkillLink(): void {
  const active = refreshActiveSoloPrototype()

  if (!existsSync(active.dir)) {
    console.warn(`[paths] active solo-prototype@${active.version} missing: ${active.dir}`)
    return
  }
  if (!existsSync(PROJECT_SKILLS_DIR)) {
    mkdirSync(PROJECT_SKILLS_DIR, { recursive: true })
  }

  const linkPath = SOLO_PROTOTYPE_SKILL_LINK
  const targetAbs = resolve(active.dir)
  const desiredRel = relative(PROJECT_SKILLS_DIR, active.dir) || '.'

  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink()) {
      const current = readlinkSync(linkPath)
      const currentAbs = resolve(PROJECT_SKILLS_DIR, current)
      if (currentAbs === targetAbs) {
        return
      }
      unlinkSync(linkPath)
    } else if (st.isDirectory() || st.isFile()) {
      console.warn(
        `[paths] replacing non-symlink ${linkPath} with symlink to solo-prototype@${active.version}`,
      )
      rmSync(linkPath, { recursive: true, force: true })
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') throw err
  }

  symlinkSync(desiredRel, linkPath)
  console.log(`[paths] active design skill solo-prototype@${active.version} → ${desiredRel}`)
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
  // 不在此处刷新 skill symlink：listSessions 等热路径会频繁调用 ensureDataRoot。
  // symlink 由启动 / prepareDesignSkillForRun / listDesignSkills 负责。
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
