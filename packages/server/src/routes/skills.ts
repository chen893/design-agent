import { Router } from 'express'
import {
  listDesignSkills,
  installUserDesignSkill,
  uninstallUserDesignSkill,
} from '@design-agent/agent-core'

export const router = Router()

router.get('/skills/design', (_req, res) => {
  res.json(listDesignSkills())
})

/** Agent / 自动化安装入口；UI 不提供全文粘贴 */
router.post('/skills/design/install', (req, res) => {
  const skillId = (req.body?.skillId as string || '').trim()
  const skillMd = typeof req.body?.skillMd === 'string' ? req.body.skillMd : ''
  const resources = req.body?.resources as Record<string, string> | undefined
  if (!skillId) return res.status(400).json({ error: 'skillId required' })
  const result = installUserDesignSkill({ skillId, skillMd, resources })
  if (!result.ok) return res.status(400).json({ error: result.error })
  console.log(`[skills] design installed: ${skillId} → ${result.path}`)
  res.json({ ok: true, path: result.path })
})

router.post('/skills/design/uninstall', (req, res) => {
  const skillId = (req.body?.skillId as string || '').trim()
  if (!skillId) return res.status(400).json({ error: 'skillId required' })
  const result = uninstallUserDesignSkill(skillId)
  if (!result.ok) {
    const status = result.error.includes('未安装') ? 404 : 400
    return res.status(status).json({ error: result.error })
  }
  console.log(`[skills] design uninstalled: ${skillId}`)
  res.json({ ok: true })
})
