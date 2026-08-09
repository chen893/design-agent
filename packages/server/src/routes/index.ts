import { Router } from 'express'
import { router as sessionsRouter } from './sessions.js'
import { router as filesRouter } from './files.js'
import { createSkillsRouter } from './skills.js'
import { router as settingsRouter } from './settings.js'
import { router as canvasRouter } from './canvas.js'
import { runtimeStore } from '../runtime-context.js'

/**
 * API 路由聚合层
 *
 * 拆分原则（Clean Code SRP）：
 *   - sessions.ts: 会话命令 / bootstrap / 可重放事件 / design-libraries
 *   - files.ts:    会话工作空间文件浏览（含路径遍历防护）
 *   - skills.ts:   技能市场（catalog 安装/卸载/列表）
 *   - settings.ts: .claude/settings.json 读写
 *
 * 持久事实由 RuntimeStore 管理；agent-state 仅保存不可持久化的 SDK 句柄和 resolver。
 */
export const router = Router()

router.use(sessionsRouter)
router.use(canvasRouter)
router.use(filesRouter)
router.use(createSkillsRouter({ store: runtimeStore }))
router.use(settingsRouter)
