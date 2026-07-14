import { Router } from 'express'
import { router as sessionsRouter } from './sessions.js'
import { router as filesRouter } from './files.js'
import { router as skillsRouter } from './skills.js'
import { router as settingsRouter } from './settings.js'

/**
 * API 路由聚合层
 *
 * 拆分原则（Clean Code SRP）：
 *   - sessions.ts: 会话 CRUD / 消息 / SSE / AskUserQuestion / design-libraries
 *   - files.ts:    会话工作空间文件浏览（含路径遍历防护）
 *   - skills.ts:   技能市场（catalog 安装/卸载/列表）
 *   - settings.ts: .claude/settings.json 读写
 *
 * 共享运行时状态（runningAgents / sseQueues / pendingQuestions）
 * 由 ../agent-state.ts 集中管理。
 */
export const router = Router()

router.use(sessionsRouter)
router.use(filesRouter)
router.use(skillsRouter)
router.use(settingsRouter)
