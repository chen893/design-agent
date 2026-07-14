import { Router } from 'express'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  PROJECT_SKILLS_DIR,
  SKILLS_CATALOG, findCatalogSkill, listInstalledSkillsSync,
} from '@design-agent/agent-core'
import type { MarketSkill } from '@design-agent/shared'

export const router = Router()

/** skillId 仅允许小写字母、数字、下划线、连字符（防目录遍历） */
const SKILL_ID_PATTERN = /^[a-z0-9_-]+$/i

// 市场目录
router.get('/skills/market', (_req, res) => {
  const installed = listInstalledSkillsSync()
  const installedIds = new Set(installed.map((s) => s.id))
  const market: MarketSkill[] = SKILLS_CATALOG.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    author: s.author,
    category: s.category,
    tags: s.tags,
    installed: installedIds.has(s.id),
  }))
  res.json(market)
})

// 已安装列表（包含 catalog 之外的本地手写技能）
router.get('/skills/installed', (_req, res) => {
  res.json(listInstalledSkillsSync())
})

// 安装：脚手架 SKILL.md 到 .claude/skills/{id}/
router.post('/skills/install', (req, res) => {
  const skillId = (req.body?.skillId as string || '').trim()
  if (!skillId) return res.status(400).json({ error: 'skillId required' })

  const catalog = findCatalogSkill(skillId)
  if (!catalog) return res.status(404).json({ error: `技能 ${skillId} 不在市场目录中` })

  if (!SKILL_ID_PATTERN.test(skillId)) {
    return res.status(400).json({ error: 'skillId 含非法字符' })
  }

  const skillDir = join(PROJECT_SKILLS_DIR, skillId)
  // 已存在则先移除（重新安装）
  if (existsSync(skillDir)) {
    try {
      rmSync(skillDir, { recursive: true, force: true })
    } catch {
      // 移除失败时继续尝试覆盖
    }
  }
  try {
    mkdirSync(skillDir, { recursive: true })
  } catch (e) {
    return res.status(500).json({ error: `创建目录失败: ${(e as Error).message}` })
  }

  // 写入 SKILL.md
  const skillMdPath = join(skillDir, 'SKILL.md')
  try {
    writeFileSync(skillMdPath, catalog.skillMd, 'utf-8')
  } catch (e) {
    return res.status(500).json({ error: `写入 SKILL.md 失败: ${(e as Error).message}` })
  }

  // 写入额外资源文件
  if (catalog.resources) {
    for (const [relPath, content] of Object.entries(catalog.resources)) {
      const targetPath = join(skillDir, relPath)
      try {
        const lastSlash = targetPath.lastIndexOf('/')
        if (lastSlash > 0) {
          mkdirSync(targetPath.slice(0, lastSlash), { recursive: true })
        }
        writeFileSync(targetPath, content, 'utf-8')
      } catch (e) {
        console.warn(`[skills] 写入资源 ${relPath} 失败:`, (e as Error).message)
      }
    }
  }

  console.log(`[skills] installed: ${skillId} → ${skillDir}`)
  res.json({ ok: true, path: skillDir })
})

// 卸载：移除 .claude/skills/{id}/
router.post('/skills/uninstall', (req, res) => {
  const skillId = (req.body?.skillId as string || '').trim()
  if (!skillId) return res.status(400).json({ error: 'skillId required' })
  if (!SKILL_ID_PATTERN.test(skillId)) {
    return res.status(400).json({ error: 'skillId 含非法字符' })
  }

  const skillDir = join(PROJECT_SKILLS_DIR, skillId)
  if (!existsSync(skillDir)) {
    return res.status(404).json({ error: `技能 ${skillId} 未安装` })
  }

  try {
    rmSync(skillDir, { recursive: true, force: true })
    console.log(`[skills] uninstalled: ${skillId}`)
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ error: `卸载失败: ${(e as Error).message}` })
  }
})
