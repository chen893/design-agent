/**
 * 可插拔设计 Skill：
 * - 内置：skills/{claude-design|design-prompts|design-taste-frontend|huashu-design|od-craft|vercel-design}
 * - 用户：`$DATA_ROOT/design-skills/<id>/`（由 Agent 经 host tool 安装，非 UI 粘贴）
 */
import {
  existsSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  renameSync,
  statSync,
  realpathSync,
} from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { DesignSkillInfo } from '@design-agent/shared'
import {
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
const MAX_SKILL_RESOURCE_COUNT = 128
const MAX_SKILL_FILE_BYTES = 1024 * 1024
const MAX_SKILL_BUNDLE_BYTES = 4 * 1024 * 1024
const SKILL_RESOURCE_ROOTS = new Set(['references', 'assets', 'project-assets'])
const MAX_CONTEXT_VIEW_FILE_COUNT = 512
const MAX_CONTEXT_VIEW_BUNDLE_BYTES = 16 * 1024 * 1024
const CONTEXT_VIEW_EXCLUDED_ROOT_ENTRIES = new Set([
  'agents',
  'project-assets',
  'script',
  'SOURCE.txt',
])

function validRelativePath(value: string): boolean {
  if (!value || value.startsWith('/') || value.includes('\\')) return false
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

function isContained(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..')
}

function validateSkillBundle(
  skillMd: string,
  resources: Array<[string, string]>,
): string | undefined {
  if (resources.length > MAX_SKILL_RESOURCE_COUNT) {
    return `Skill 资源不能超过 ${MAX_SKILL_RESOURCE_COUNT} 个文件`
  }
  let totalBytes = Buffer.byteLength(skillMd, 'utf8')
  if (totalBytes > MAX_SKILL_FILE_BYTES) return 'SKILL.md 文件过大'

  for (const [path, content] of resources) {
    if (!validRelativePath(path) || !SKILL_RESOURCE_ROOTS.has(path.split('/')[0]!)) {
      return `非法 Skill 资源路径: ${path}`
    }
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > MAX_SKILL_FILE_BYTES) return `Skill 资源文件过大: ${path}`
    totalBytes += bytes
  }
  if (totalBytes > MAX_SKILL_BUNDLE_BYTES) return 'Skill 资源总大小超出限制'
  return undefined
}

export type ResolvedDesignSkill = {
  id: string
  dir: string
  versionLabel: string
  source: 'builtin' | 'user'
  projectAssets: readonly DesignSkillProjectAsset[]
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

export function resolveDesignSkill(id: string | undefined | null): ResolvedDesignSkill {
  const selectedId = selectedDesignSkillId(id)
  if (isBuiltinDesignSkillId(selectedId)) {
    const dir = builtinDirForId(selectedId)
    if (!dir) throw new Error(`Design Skill is not installed: ${selectedId}`)
    return {
      id: selectedId,
      dir,
      versionLabel: '',
      source: 'builtin',
      projectAssets: readProjectAssets(dir),
    }
  }
  const dir = userDesignSkillDir(selectedId)
  if (!dir) throw new Error(`Design Skill is not installed: ${selectedId}`)
  return {
    id: selectedId,
    dir,
    versionLabel: '',
    source: 'user',
    projectAssets: readProjectAssets(dir),
  }
}

function selectedDesignSkillId(id: string | undefined | null): string {
  if (id == null) return DEFAULT_DESIGN_SKILL_ID
  const selectedId = id.trim()
  if (!selectedId) throw new Error('Design Skill id cannot be empty')
  if (!isValidDesignSkillId(selectedId)) {
    throw new Error(`Invalid Design Skill id: ${selectedId}`)
  }
  return selectedId
}

function userDesignSkillDir(id: string): string | undefined {
  const dir = join(getUserDesignSkillsRoot(), id)
  const skillMdPath = join(dir, 'SKILL.md')
  if (!existsSync(skillMdPath)) return undefined
  try {
    if (!lstatSync(dir).isDirectory() || !lstatSync(skillMdPath).isFile()) return undefined
  } catch {
    return undefined
  }
  return dir
}

function readProjectAssets(skillDir: string): DesignSkillProjectAsset[] {
  const metadata = parseSkillMd(readFileSync(join(skillDir, 'SKILL.md'), 'utf-8'))
  return metadata.projectAssets.map((asset) => {
    const skillRoot = realpathSync(skillDir)
    const sourcePath = join(skillRoot, asset.source)
    const sourceReal = realpathSync(sourcePath)
    if (!isContained(skillRoot, sourceReal) || !statSync(sourceReal).isFile()) {
      throw new Error(`Project asset is not a regular file inside ${skillDir}: ${asset.source}`)
    }
    return asset
  })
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
      source: 'builtin',
      examplePrompt: def.examplePrompt,
      selectable: true,
      isDefault: def.id === DEFAULT_DESIGN_SKILL_ID,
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
      source: 'user',
      selectable: true,
      isDefault: false,
    })
  }
  return out
}

/** Resolve every currently selectable Skill; skip a bundle that became invalid after listing. */
export function listResolvedDesignSkills(): ResolvedDesignSkill[] {
  const resolved: ResolvedDesignSkill[] = []
  for (const skill of listDesignSkills()) {
    try {
      resolved.push(resolveDesignSkill(skill.id))
    } catch {
      // A malformed optional Skill must not prevent the active Skill from running.
    }
  }
  return resolved
}

export type InstallDesignSkillResult =
  | { ok: true; path: string }
  | { ok: false; error: string }

/** Install a declarative user Design Skill bundle for later isolated loading. */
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
  let metadata
  try {
    metadata = parseSkillMd(opts.skillMd)
  } catch (error) {
    return { ok: false, error: `SKILL.md frontmatter 无效: ${(error as Error).message}` }
  }
  if (!metadata.name || !metadata.description) {
    return { ok: false, error: 'SKILL.md frontmatter 须包含 name 和 description' }
  }
  if (metadata.name !== skillId) {
    return { ok: false, error: 'SKILL.md frontmatter.name 必须与 skillId 一致' }
  }

  const resources = Object.entries(opts.resources ?? {})
  const validationError = validateSkillBundle(opts.skillMd, resources)
  if (validationError) return { ok: false, error: validationError }

  const root = getUserDesignSkillsRoot()
  mkdirSync(root, { recursive: true })
  const skillDir = join(root, skillId)
  if (existsSync(skillDir)) {
    return { ok: false, error: `设计 Skill 已存在: ${skillId}` }
  }
  const stagingDir = join(root, `.${skillId}.${randomUUID()}.staging`)
  try {
    mkdirSync(stagingDir, { recursive: false })
    writeFileSync(join(stagingDir, 'SKILL.md'), opts.skillMd, 'utf-8')
    for (const [relPath, content] of resources) {
      const target = join(stagingDir, relPath)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content, 'utf-8')
    }
    readProjectAssets(stagingDir)
    renameSync(stagingDir, skillDir)
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true })
    return { ok: false, error: `安装 Design Skill 失败: ${(error as Error).message}` }
  }
  return { ok: true, path: skillDir }
}

export type UninstallDesignSkillResult =
  | { ok: true; path: string }
  | {
      ok: false
      reason: 'builtin' | 'invalid_id' | 'not_installed'
      error: string
    }

export function uninstallUserDesignSkill(skillId: string): UninstallDesignSkillResult {
  const id = skillId.trim()
  if (isBuiltinDesignSkillId(id)) {
    return { ok: false, reason: 'builtin', error: '不能卸载内置设计 Skill' }
  }
  if (!isValidUserDesignSkillId(id)) {
    return { ok: false, reason: 'invalid_id', error: '非法 skillId' }
  }
  const skillDir = join(getUserDesignSkillsRoot(), id)
  if (!existsSync(skillDir)) {
    return { ok: false, reason: 'not_installed', error: `设计 Skill 未安装: ${id}` }
  }
  rmSync(skillDir, { recursive: true, force: true })
  return { ok: true, path: skillDir }
}

/** Resolve the selected Skill without publishing it into repository-level discovery. */
export function prepareDesignSkillForRun(designSkillId: string | undefined | null): ResolvedDesignSkill {
  return resolveDesignSkill(designSkillId)
}

/**
 * Build an immutable read-only context snapshot for exactly one Design Skill.
 * Host-owned project assets, scripts and hidden metadata are deliberately omitted.
 * The snapshot is an additional read root, not an SDK plugin or discovery source.
 */
export function prepareDesignSkillContextView(skill: ResolvedDesignSkill): string {
  ensureDataRoot()
  const files = collectContextViewFiles(skill.dir)
  const fingerprint = contextViewFingerprint(files)
  const viewsRoot = join(getDataRoot(), 'runtime-skill-contexts')
  const viewDir = join(viewsRoot, `${skill.id}-${fingerprint}`)
  if (existsSync(join(viewDir, 'SKILL.md'))) {
    const existingFingerprint = contextViewFingerprint(
      collectContextViewFiles(viewDir, { rejectExcludedEntries: true }),
    )
    if (existingFingerprint !== fingerprint) {
      throw new Error(`Design Skill context view failed integrity validation: ${skill.id}`)
    }
    return viewDir
  }

  mkdirSync(viewsRoot, { recursive: true })
  const stagingDir = join(viewsRoot, `.${skill.id}.${fingerprint}.${randomUUID()}.staging`)
  try {
    mkdirSync(stagingDir, { recursive: true })
    for (const file of files) {
      const destination = join(stagingDir, file.relativePath)
      mkdirSync(dirname(destination), { recursive: true })
      writeFileSync(destination, file.content)
    }
    renameSync(stagingDir, viewDir)
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true })
    if (!existsSync(join(viewDir, 'SKILL.md'))) throw error
  }
  return viewDir
}

interface ContextViewFile {
  relativePath: string
  content: Buffer
}

function collectContextViewFiles(
  skillDir: string,
  options: { rejectExcludedEntries?: boolean } = {},
): ContextViewFile[] {
  const root = realpathSync(skillDir)
  const files: ContextViewFile[] = []
  let totalBytes = 0

  const visit = (directory: string, relativeDirectory = ''): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = relativeDirectory ? join(relativeDirectory, entry.name) : entry.name
      const rootEntry = relativePath.split(sep)[0]!
      if (CONTEXT_VIEW_EXCLUDED_ROOT_ENTRIES.has(rootEntry) || entry.name.startsWith('.')) {
        if (options.rejectExcludedEntries) {
          throw new Error(`Design Skill context view contains a forbidden entry: ${relativePath}`)
        }
        continue
      }
      const sourcePath = join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        throw new Error(`Design Skill context resources cannot contain symlinks: ${relativePath}`)
      }
      if (entry.isDirectory()) {
        visit(sourcePath, relativePath)
        continue
      }
      if (!entry.isFile()) continue
      const content = readFileSync(sourcePath)
      totalBytes += content.byteLength
      files.push({ relativePath, content })
      if (
        files.length > MAX_CONTEXT_VIEW_FILE_COUNT
        || totalBytes > MAX_CONTEXT_VIEW_BUNDLE_BYTES
      ) {
        throw new Error('Design Skill context view exceeds runtime resource limits')
      }
    }
  }

  visit(root)
  if (!files.some((file) => file.relativePath === 'SKILL.md')) {
    throw new Error(`Design Skill is missing SKILL.md: ${skillDir}`)
  }
  return files.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
}

function contextViewFingerprint(files: readonly ContextViewFile[]): string {
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(file.relativePath)
    hash.update('\0')
    hash.update(file.content)
    hash.update('\0')
  }
  return hash.digest('hex')
}

/** 默认内置 id（命名注册表） */
export function resolveLatestSelectableBuiltinId(): string {
  return DEFAULT_DESIGN_SKILL_ID
}
