import express from 'express'
import type { Server } from 'node:http'
import type { NextFunction, Request, Response } from 'express'
import {
  ensureDataRoot,
  loadRepoDotEnv,
  PROJECT_CLAUDE_DIR,
} from '@design-agent/agent-core'
import { appError } from '@design-agent/shared'
import { router as apiRouter } from './routes/index.js'
import { createDesignLibraryAssetsRouter } from './routes/design-library-assets.js'
import { runtimeConfig } from './runtime-config.js'
import {
  canvasArtifactStore,
  eventHub,
  releaseRuntimeOwnership,
  runCoordinator,
  runtimeStore,
  turnTelemetry,
} from './runtime-context.js'

loadRepoDotEnv()

if (!process.env.CLAUDE_CONFIG_DIR) {
  process.env.CLAUDE_CONFIG_DIR = PROJECT_CLAUDE_DIR
}

process.on('uncaughtException', (error) => {
  console.error('[server] uncaughtException:', error.message, error.stack)
  void gracefulShutdown('uncaughtException', 1)
})
process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandledRejection:', reason)
  void gracefulShutdown('unhandledRejection', 1)
})
process.on('SIGPIPE', () => {
  console.warn('[server] received SIGPIPE')
})

let shuttingDown = false
let server: Server | undefined = undefined
let runtimeResourcesClosed = false

async function gracefulShutdown(signal: string, initialExitCode = 0): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  console.warn(`[server] received ${signal}, shutting down`)
  let exitCode = initialExitCode
  runCoordinator.beginShutdown()
  const httpClosed = closeHttpServer(server)
  eventHub.closeAll()
  try {
    await Promise.all([
      httpClosed,
      runCoordinator.shutdownActiveRuns(),
    ])
  } catch (error) {
    exitCode = 1
    console.warn('[server] graceful shutdown failed:', (error as Error).message)
  }
  try {
    runtimeStore.reconcileInterruptedTurns()
  } catch (error) {
    exitCode = 1
    console.warn('[server] runtime reconciliation failed:', (error as Error).message)
  } finally {
    try {
      await turnTelemetry.shutdown()
      closeRuntimeResources()
    } catch (error) {
      exitCode = 1
      console.warn('[server] runtime resource shutdown failed:', (error as Error).message)
    }
    process.exit(exitCode)
  }
}

function closeRuntimeResources(): void {
  if (runtimeResourcesClosed) return
  runtimeResourcesClosed = true
  let databaseError: unknown
  try {
    runtimeStore.close()
  } catch (error) {
    databaseError = error
  }
  try {
    releaseRuntimeOwnership()
  } catch (lockError) {
    if (databaseError) {
      throw new AggregateError(
        [databaseError, lockError],
        'Database close and runtime owner release both failed',
        { cause: lockError },
      )
    }
    throw lockError
  }
  if (databaseError) throw databaseError
}

function closeHttpServer(activeServer: Server | undefined): Promise<void> {
  if (!activeServer) return Promise.resolve()
  return new Promise((resolve, reject) => {
    activeServer.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

process.on('SIGTERM', () => { void gracefulShutdown('SIGTERM') })
process.on('SIGINT', () => { void gracefulShutdown('SIGINT') })

try {
  ensureDataRoot()
  runtimeStore.reconcileInterruptedTurns()
  for (const session of runtimeStore.listSessionRecords()) {
    try {
      canvasArtifactStore.recoverPublications(
        session,
        (turnId) => runtimeStore.getTurn(turnId)?.state === 'succeeded',
      )
    } catch (error) {
      console.warn(`[server] canvas reconciliation failed for ${session.id}:`, (error as Error).message)
    }
  }
} catch (error) {
  console.error('[server] startup failed:', error)
  try {
    closeRuntimeResources()
  } catch (cleanupError) {
    console.error('[server] startup cleanup failed:', cleanupError)
  }
  process.exit(1)
}

const app = express()
app.use((request, response, next) => {
  if (
    (request.method === 'POST' || request.method === 'PATCH')
    && !request.is('application/json')
  ) {
    return response.status(415).json({
      error: appError('VALIDATION', '请求必须使用 application/json'),
    })
  }
  next()
})
app.use(express.json({ limit: runtimeConfig.httpJsonBodyLimitBytes }))
app.use(
  '/design-libraries',
  createDesignLibraryAssetsRouter(),
)
app.use('/api', apiRouter)
app.use((
  error: unknown,
  _request: Request,
  response: Response,
  next: NextFunction,
) => {
  if (response.headersSent) return next(error)
  const detail = error instanceof Error ? error.message : String(error)
  console.error('[server] request failed:', detail)
  return response.status(500).json({ error: appError('INTERNAL') })
})

server = app.listen(runtimeConfig.port, () => {
  console.log(`[server] Design Agent server running at http://localhost:${runtimeConfig.port}`)
  for (const session of runtimeStore.listSessions()) void runCoordinator.pump(session.id)
})

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[server] Port ${runtimeConfig.port} already in use`)
  } else {
    console.error('[server] Error:', error)
  }
  void gracefulShutdown('server error', 1)
})
