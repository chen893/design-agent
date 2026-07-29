import { Router } from 'express'
import {
  listDesignSkills,
  installUserDesignSkill,
  uninstallUserDesignSkill,
} from '@design-agent/agent-core'
import { appError } from '@design-agent/shared'

export const router = Router()

router.get('/skills/design', (_req, res) => {
  res.json(listDesignSkills())
})

/** Agent / 自动化安装入口；UI 不提供全文粘贴 */
router.post('/skills/design/install', (req, res) => {
  const skillId = (req.body?.skillId as string || '').trim()
  const skillMd = typeof req.body?.skillMd === 'string' ? req.body.skillMd : ''
  const resources = req.body?.resources as Record<string, string> | undefined
  if (!skillId) return res.status(400).json({ error: appError('VALIDATION', 'skillId required') })
  try {
    const result = installUserDesignSkill({ skillId, skillMd, resources })
    if (!result.ok) return res.status(400).json({ error: appError('VALIDATION', result.error) })
    console.log(`[skills] design installed: ${skillId} → ${result.path}`)
    res.json({ ok: true, path: result.path })
  } catch (e) {
    res.status(500).json({ error: appError('INTERNAL', '安装 Design Skill 失败', (e as Error).message) })
  }
})

router.post('/skills/design/uninstall', (req, res) => {
  const skillId = (req.body?.skillId as string || '').trim()
  if (!skillId) return res.status(400).json({ error: appError('VALIDATION', 'skillId required') })
  try {
    const result = uninstallUserDesignSkill(skillId)
    if (!result.ok) {
      const status = result.error.includes('未安装') ? 404 : 400
      const code = status === 404 ? 'NOT_FOUND' : 'VALIDATION'
      return res.status(status).json({ error: appError(code, result.error) })
    }
    console.log(`[skills] design uninstalled: ${skillId}`)
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ error: appError('INTERNAL', '卸载 Design Skill 失败', (e as Error).message) })
  }
})
