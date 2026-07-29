import express from 'express'
import cors from 'cors'
import {
  router as apiRouter,
} from './routes/index.js'
import {
  ensureDataRoot,
  ensureSoloPrototypeSkillLink,
  getDesignLibrariesRoot,
  loadRepoDotEnv,
  PROJECT_CLAUDE_DIR,
} from '@design-agent/agent-core'
import { shutdownAllAgents, runningAgents } from './agent-state.js'
import { runSessionHygiene } from './session-hygiene.js'
import { markShutdown, setEndIntent } from './session-lifecycle.js'

// 图像套餐等应用配置：仓库根 .env（与 .claude/settings.json 的 Agent 模型密钥分离）
loadRepoDotEnv()

// SDK getSessionMessages / resume 读盘依赖此目录（query 子进程也会再设一次）
if (!process.env.CLAUDE_CONFIG_DIR) {
  process.env.CLAUDE_CONFIG_DIR = PROJECT_CLAUDE_DIR
}
// 进程级错误处理：防止未捕获的异常/拒绝导致服务器静默崩溃
process.on('uncaughtException', (err) => {
  console.error('[server] uncaughtException:', err.message, err.stack)
})
process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandledRejection:', reason)
})
// 防止 SDK 子进程的信号传播导致父进程退出
process.on('SIGPIPE', () => {
  console.warn('[server] received SIGPIPE (ignored)')
})

// 优雅关闭：SIGTERM/SIGINT 时等待所有 agent 清理完成再退出
let shuttingDown = false
async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  console.warn(`[server] received ${signal}, shutting down gracefully...`)
  try {
    const ids = Array.from(runningAgents.keys())
    for (const id of ids) setEndIntent(id, 'shutdown')
    const sessionIds = await Promise.race([
      shutdownAllAgents(),
      new Promise<string[]>((resolve) => setTimeout(() => resolve(ids), 8_000)),
    ])
    await Promise.allSettled(sessionIds.map((id) => markShutdown(id)))
    // 磁盘上仍可能残留 running（onDone 与 exit 竞态）— 再扫一遍
    await runSessionHygiene({ gcEmpty: false })
  } catch (e) {
    console.warn(`[server] graceful shutdown error:`, (e as Error).message)
  }
  process.exit(0)
}
process.on('SIGTERM', () => { void gracefulShutdown('SIGTERM') })
process.on('SIGINT', () => { void gracefulShutdown('SIGINT') })
process.on('exit', (code) => {
  console.log(`[server] process exiting with code ${code}`)
})

const app = express()
const PORT = 5181

app.use(cors())
app.use(express.json({ limit: '10mb' }))

ensureDataRoot()
ensureSoloPrototypeSkillLink()

// 启动时愈合僵尸 running、清理历史空草稿（不等待完成后再 listen，避免阻塞；错误仅日志）
void runSessionHygiene().catch((err) => {
  console.warn('[server] session hygiene failed:', (err as Error).message)
})

// 设计库资源（preview HTML / icons / metadata）以只读静态方式对外暴露
// 必须与 listDesignLibraries() 同源：尊重 DESIGN_LIBRARIES_ROOT env 覆盖
// 前端 ResourcePackPicker 的缩略图走 `/design-libraries/<id>/preview/<file>.html`
app.use(
  '/design-libraries',
  express.static(getDesignLibrariesRoot(), {
    fallthrough: true,
    maxAge: '1h',
    index: false,
    redirect: false,
  }),
)

app.use('/api', apiRouter)

const server = app.listen(PORT, () => {
  console.log(`[server] Design Agent server running at http://localhost:${PORT}`)
})

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[server] Port ${PORT} already in use. Exiting gracefully.`)
    process.exit(0)
  } else {
    console.error('[server] Error:', err)
    process.exit(1)
  }
})
