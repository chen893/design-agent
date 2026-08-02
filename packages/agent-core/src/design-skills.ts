/**
 * 可插拔设计 Skill：
 * - 内置：skills/{claude-design|design-prompts|design-taste-frontend|huashu-design|od-craft|vercel-design}
 * - 用户：`$DATA_ROOT/design-skills/<id>/`（由 Agent 经 host tool 安装，非 UI 粘贴）
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { DesignSkillInfo } from '@design-agent/shared'
import {
  PROJECT_SKILLS_DIR,
  SKILLS_DIR,
  ensureDataRoot,
  getDataRoot,
  getUserDesignSkillsRoot,
} from './paths.js'
import { parseSkillMd } from './skill-md.js'

export type BuiltinDesignSkillId =
  | 'claude-design'
  | 'design-prompts'
  | 'design-taste-frontend'
  | 'huashu-design'
  | 'od-craft'
  | 'vercel-design'

export type BuiltinDesignSkillDef = {
  id: BuiltinDesignSkillId
  /** skills/ 下目录名（与 id 相同） */
  dirName: string
  label: string
  summary: string
  examplePrompt: string
  projectAssets?: readonly DesignSkillProjectAsset[]
}

export type DesignSkillProjectAsset = {
  /** Path relative to the Skill root. */
  source: string
  /** Destination path relative to the generated project root. */
  path: string
  /** URL used by HTML pages under project/pages/. */
  href: string
}

/** 面向用户的内置设计 Skill */
export const BUILTIN_DESIGN_SKILLS: readonly BuiltinDesignSkillDef[] = [
  {
    id: 'claude-design',
    dirName: 'claude-design',
    label: 'Claude Design · 默认',
    summary: '完整设计哲学 + 14 道程序化流程；适合通用原型/官网/多屏',
    examplePrompt: '设计一个现代感的 SaaS 产品着陆页',
  },
  {
    id: 'design-prompts',
    dirName: 'design-prompts',
    label: '风格目录',
    summary: '按产品语境自主选定一套视觉系统再实现，不问风格',
    examplePrompt: '做一个健康类消费 App 的落地页，你来选定合适的视觉风格',
  },
  {
    id: 'design-taste-frontend',
    dirName: 'design-taste-frontend',
    label: 'Taste · 单页 HTML',
    summary: '抗模板化落地页与作品集；原生 HTML/CSS/JS，依赖仅走已验证 CDN',
    examplePrompt: '做一个有辨识度的单页品牌官网，只用原生前端和 CDN 依赖',
  },
  {
    id: 'huashu-design',
    dirName: 'huashu-design',
    label: '花叔三方向',
    summary: '新设计先出三版真实初稿让人选，再精做（含样例参照）',
    examplePrompt: '做一款 AI 写作工具官网，先给我三个差异化方向初稿',
  },
  {
    id: 'od-craft',
    dirName: 'od-craft',
    label: 'OD 品位',
    summary: '抗 AI-slop 的落地页/产品 UI 品位与自审，偏生产级前端感',
    examplePrompt: '做一版抗模板感的精品落地页，面向设计意识强的受众',
  },
  {
    id: 'vercel-design',
    dirName: 'vercel-design',
    label: 'Vercel Design',
    summary: '官方 Vercel 品牌与报告设计规范；Geist、黑白主题、数据叙事与决策页',
    examplePrompt: '按 Vercel 官方设计系统做一份响应式性能分析报告页',
    projectAssets: [{
      source: 'assets/vercel-brand.css',
      path: 'assets/vercel-brand.css',
      href: '../assets/vercel-brand.css',
    }],
  },
] as const

export const BUILTIN_DESIGN_SKILL_IDS = BUILTIN_DESIGN_SKILLS.map((s) => s.id) as BuiltinDesignSkillId[]

/** 默认设计 Skill */
export const DEFAULT_DESIGN_SKILL_ID: BuiltinDesignSkillId = 'claude-design'

const BUILTIN_BY_ID = new Map(BUILTIN_DESIGN_SKILLS.map((s) => [s.id, s]))

function truncateSummary(text: string, max = 72): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (one.length <= max) return one
  return `${one.slice(0, max - 1)}…`
}

/** 用户 skillId：字母数字/下划线/连字符；不可占用内置 id */
const USER_SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i

export type ResolvedDesignSkill = {
  id: string
  dir: string
  versionLabel: string
  source: 'builtin' | 'user'
  scriptDir: string | null
  projectAssets: readonly DesignSkillProjectAsset[]
}

export function designSkillPluginName(skillId: string): string {
  return `design-agent-${skillId}`
}

export function qualifiedDesignSkillName(skillId: string): string {
  return `${designSkillPluginName(skillId)}:${skillId}`
}

export function getBuiltinDesignSkillDef(id: string): BuiltinDesignSkillDef | undefined {
  return BUILTIN_BY_ID.get(id as BuiltinDesignSkillId)
}

export function builtinDirForId(id: string): string | null {
  const def = getBuiltinDesignSkillDef(id)
  if (!def) return null
  const dir = join(SKILLS_DIR, def.dirName)
  return existsSync(join(dir, 'SKILL.md')) ? dir : null
}

export function isBuiltinDesignSkillId(id: string): boolean {
  return BUILTIN_BY_ID.has(id as BuiltinDesignSkillId)
}

export function isValidUserDesignSkillId(id: string): boolean {
  if (!USER_SKILL_ID_RE.test(id) || id === '.' || id === '..') return false
  if (isBuiltinDesignSkillId(id)) return false
  return true
}

export function isValidDesignSkillId(id: string): boolean {
  return isBuiltinDesignSkillId(id) || isValidUserDesignSkillId(id)
}

function listPresentBuiltins(): BuiltinDesignSkillDef[] {
  return BUILTIN_DESIGN_SKILLS.filter((s) => builtinDirForId(s.id) != null)
}

/**
 * 校验 / 归一化设计 Skill id。非法或不存在则回退默认。
 */
export function sanitizeDesignSkillId(id: string | undefined | null): string {
  if (!id?.trim()) return DEFAULT_DESIGN_SKILL_ID
  const trimmed = id.trim()

  if (isBuiltinDesignSkillId(trimmed)) {
    return builtinDirForId(trimmed) ? trimmed : DEFAULT_DESIGN_SKILL_ID
  }

  if (!isValidUserDesignSkillId(trimmed)) return DEFAULT_DESIGN_SKILL_ID
  const userDir = join(getUserDesignSkillsRoot(), trimmed)
  if (!existsSync(join(userDir, 'SKILL.md'))) return DEFAULT_DESIGN_SKILL_ID
  return trimmed
}

export function resolveDesignSkill(id: string | undefined | null): ResolvedDesignSkill {
  const safe = sanitizeDesignSkillId(id)
  if (isBuiltinDesignSkillId(safe)) {
    const def = getBuiltinDesignSkillDef(safe)!
    const dir = builtinDirForId(safe)!
    const scriptDir = join(dir, 'script')
    return {
      id: safe,
      dir,
      versionLabel: '',
      source: 'builtin',
      scriptDir: existsSync(scriptDir) ? scriptDir : null,
      projectAssets: def.projectAssets ?? [],
    }
  }
  const dir = join(getUserDesignSkillsRoot(), safe)
  const scriptDir = join(dir, 'script')
  return {
    id: safe,
    dir,
    versionLabel: '',
    source: 'user',
    scriptDir: existsSync(scriptDir) ? scriptDir : null,
    projectAssets: [],
  }
}

function readSkillMeta(skillDir: string, fallbackId: string): { name: string; description: string } {
  const skillMdPath = join(skillDir, 'SKILL.md')
  let name = fallbackId
  let description = ''
  if (existsSync(skillMdPath)) {
    try {
      const meta = parseSkillMd(readFileSync(skillMdPath, 'utf-8'))
      if (meta.name) name = meta.name
      if (meta.description) description = meta.description
    } catch { /* ignore */ }
  }
  return { name, description }
}

export function listDesignSkills(): DesignSkillInfo[] {
  ensureDataRoot()
  const out: DesignSkillInfo[] = []

  for (const def of listPresentBuiltins()) {
    const dir = builtinDirForId(def.id)!
    const meta = readSkillMeta(dir, def.id)
    out.push({
      id: def.id,
      name: meta.name || def.id,
      description: meta.description || def.summary,
      label: def.label,
      summary: def.summary,
      path: dir,
      source: 'builtin',
      examplePrompt: def.examplePrompt,
      selectable: true,
    })
  }

  const root = getUserDesignSkillsRoot()
  if (!existsSync(root)) return out
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return out
  }
  for (const id of entries.sort()) {
    if (!isValidUserDesignSkillId(id)) continue
    const dir = join(root, id)
    if (!existsSync(join(dir, 'SKILL.md'))) continue
    const meta = readSkillMeta(dir, id)
    const summary = truncateSummary(meta.description || meta.name || id)
    out.push({
      id,
      name: meta.name,
      description: meta.description,
      label: meta.name || id,
      summary,
      path: dir,
      source: 'user',
      selectable: true,
    })
  }
  return out
}

export type InstallDesignSkillResult =
  | { ok: true; path: string }
  | { ok: false; error: string }

/**
 * 安装用户设计 Skill 到 `.data/design-skills/<id>/`，并 symlink 到 `.claude/skills/<id>`。
 * 供 Agent（host tool）调用；UI 不提供全文粘贴入口。
 */
export function installUserDesignSkill(opts: {
  skillId: string
  skillMd: string
  resources?: Record<string, string>
}): InstallDesignSkillResult {
  const skillId = opts.skillId.trim()
  if (!isValidUserDesignSkillId(skillId)) {
    return {
      ok: false,
      error: 'skillId 须为字母数字/下划线/连字符，且不能与内置设计 Skill id 冲突',
    }
  }
  if (!opts.skillMd.trim()) {
    return { ok: false, error: 'SKILL.md 内容不能为空' }
  }
  const metadata = parseSkillMd(opts.skillMd)
  if (!metadata.name || !metadata.description) {
    return { ok: false, error: 'SKILL.md frontmatter 须包含 name 和 description' }
  }
  if (metadata.name !== skillId) {
    return { ok: false, error: 'SKILL.md frontmatter.name 必须与 skillId 一致' }
  }

  const root = getUserDesignSkillsRoot()
  mkdirSync(root, { recursive: true })
  const skillDir = join(root, skillId)
  if (existsSync(skillDir)) {
    rmSync(skillDir, { recursive: true, force: true })
  }
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), opts.skillMd, 'utf-8')

  if (opts.resources) {
    for (const [relPath, content] of Object.entries(opts.resources)) {
      if (relPath.includes('..') || relPath.startsWith('/') || relPath.includes('\\')) {
        continue
      }
      const target = join(skillDir, relPath)
      if (!target.startsWith(skillDir + sep) && target !== skillDir) continue
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content, 'utf-8')
    }
  }

  ensureDesignSkillDiscoverable(skillId, skillDir)
  return { ok: true, path: skillDir }
}

export function uninstallUserDesignSkill(skillId: string): InstallDesignSkillResult {
  const id = skillId.trim()
  if (isBuiltinDesignSkillId(id)) {
    return { ok: false, error: '不能卸载内置设计 Skill' }
  }
  if (!isValidUserDesignSkillId(id)) return { ok: false, error: '非法 skillId' }
  const skillDir = join(getUserDesignSkillsRoot(), id)
  if (!existsSync(skillDir)) return { ok: false, error: `设计 Skill 未安装: ${id}` }
  rmSync(skillDir, { recursive: true, force: true })
  const link = join(PROJECT_SKILLS_DIR, id)
  try {
    if (existsSync(link) || lstatSync(link).isSymbolicLink()) {
      unlinkSync(link)
    }
  } catch {
    // ignore missing link
  }
  return { ok: true, path: skillDir }
}

/** 确保 SDK 能在 `.claude/skills/<id>` 发现该设计 Skill */
export function ensureDesignSkillDiscoverable(skillId: string, skillDir: string): void {
  mkdirSync(PROJECT_SKILLS_DIR, { recursive: true })
  const linkPath = join(PROJECT_SKILLS_DIR, skillId)
  const desiredRel = relative(PROJECT_SKILLS_DIR, resolve(skillDir))
  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink()) {
      const cur = readlinkSync(linkPath)
      if (cur === desiredRel) return
      unlinkSync(linkPath)
    } else {
      rmSync(linkPath, { recursive: true, force: true })
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') throw err
  }
  symlinkSync(desiredRel, linkPath)
}

/** 运行前：内置 / 用户 skill 均确保可发现 */
export function prepareDesignSkillForRun(designSkillId: string | undefined | null): ResolvedDesignSkill {
  const resolved = resolveDesignSkill(designSkillId)
  ensureDesignSkillDiscoverable(resolved.id, resolved.dir)
  return resolved
}

/**
 * Build an isolated local plugin that exposes exactly one Design Skill.
 * This lets SDK sessions use settingSources: [] without inheriting the repo CLAUDE.md.
 */
export function prepareDesignSkillPlugin(skill: ResolvedDesignSkill): string {
  ensureDataRoot()
  const pluginDir = join(getDataRoot(), 'runtime-plugins', skill.id)
  const manifestDir = join(pluginDir, '.claude-plugin')
  const pluginSkillsDir = join(pluginDir, 'skills')
  mkdirSync(manifestDir, { recursive: true })
  mkdirSync(pluginSkillsDir, { recursive: true })
  writeFileSync(
    join(manifestDir, 'plugin.json'),
    JSON.stringify({
      name: designSkillPluginName(skill.id),
      version: '1.0.0',
      description: `Isolated runtime loader for ${skill.id}`,
    }, null, 2) + '\n',
    'utf-8',
  )

  const linkPath = join(pluginSkillsDir, skill.id)
  const desiredTarget = resolve(skill.dir)
  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink() && readlinkSync(linkPath) === desiredTarget) return pluginDir
    if (st.isSymbolicLink()) unlinkSync(linkPath)
    else rmSync(linkPath, { recursive: true, force: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  symlinkSync(desiredTarget, linkPath)
  return pluginDir
}

/** 在会话 workspace 写入当前设计 Skill 指针（仅供 Host 调试，模型不可读写 `.da`）。 */
export function writeActiveSkillPointer(workspacePath: string, skill: ResolvedDesignSkill): void {
  const daDir = join(workspacePath, '.da')
  mkdirSync(daDir, { recursive: true })
  writeFileSync(
    join(daDir, 'active-skill.json'),
    `${JSON.stringify({
      id: skill.id,
      path: skill.dir,
      source: skill.source,
      writtenAt: new Date().toISOString(),
    }, null, 2)}\n`,
    'utf-8',
  )
}

/** 默认内置 id（命名注册表） */
export function resolveLatestSelectableBuiltinId(): string {
  return DEFAULT_DESIGN_SKILL_ID
}
