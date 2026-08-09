import { Router } from 'express'
import {
  isValidUserDesignSkillId,
  listDesignSkills,
  uninstallUserDesignSkill,
  type UninstallDesignSkillResult,
} from '@design-agent/agent-core'
import { appError, type DesignSkillInfo } from '@design-agent/shared'
import {
  findDesignSkillReferences,
  type DesignSkillReferenceStore,
} from '../design-skill-usage.js'

export interface SkillsRouterDependencies {
  store: DesignSkillReferenceStore
  listSkills?: () => DesignSkillInfo[]
  uninstallSkill?: (skillId: string) => UninstallDesignSkillResult
}

export function createSkillsRouter({
  store,
  listSkills = listDesignSkills,
  uninstallSkill = uninstallUserDesignSkill,
}: SkillsRouterDependencies): Router {
  const router = Router()

  router.get('/skills/design', (_req, res) => {
    res.json(listSkills())
  })

  router.post('/skills/design/uninstall', (req, res) => {
    const skillId = typeof req.body?.skillId === 'string' ? req.body.skillId.trim() : ''
    if (!skillId) {
      return res.status(400).json({ error: appError('VALIDATION', 'skillId required') })
    }
    if (!isValidUserDesignSkillId(skillId)) {
      return res.status(400).json({ error: appError('VALIDATION', '该 Design Skill 不可卸载') })
    }
    if (!listSkills().some((skill) => skill.id === skillId && skill.source === 'user')) {
      return res.status(404).json({ error: appError('NOT_FOUND', `设计 Skill 未安装: ${skillId}`) })
    }

    try {
      const references = findDesignSkillReferences(store, skillId)
      if (references.length > 0) {
        return res.status(409).json({
          error: appError(
            'SESSION_BUSY',
            '仍有会话或未完成任务使用该 Design Skill，请先切换会话选择并结束相关任务',
          ),
        })
      }

      const result = uninstallSkill(skillId)
      if (!result.ok) {
        const status = result.reason === 'not_installed' ? 404 : 400
        const code = status === 404 ? 'NOT_FOUND' : 'VALIDATION'
        return res.status(status).json({ error: appError(code, result.error) })
      }
      console.log(`[skills] design uninstalled: ${skillId}`)
      return res.json({ ok: true })
    } catch (error) {
      console.error('[skills] uninstall failed:', (error as Error).message)
      return res.status(500).json({ error: appError('INTERNAL', '卸载 Design Skill 失败') })
    }
  })

  return router
}
