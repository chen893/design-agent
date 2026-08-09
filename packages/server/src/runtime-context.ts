import { join } from 'node:path'
import { getDataRoot, loadRepoDotEnv, runDesignAgent } from '@design-agent/agent-core'
import { AgentRuntimeState } from './agent-state.js'
import { RunCoordinator } from './run-coordinator.js'
import { RuntimeStore } from './runtime-store.js'
import { runtimeConfig } from './runtime-config.js'
import { SessionService } from './session-service.js'
import { RuntimeEventHub } from './event-hub.js'
import { acquireRuntimeOwnerLock } from './runtime-owner-lock.js'
import { CanvasArtifactStore } from './canvas-revisions.js'
import { CanvasGenerationService } from './canvas-generation-service.js'
import { TurnTelemetry } from './turn-telemetry.js'

loadRepoDotEnv()

function createRuntimeContext() {
  const dataRoot = getDataRoot()
  const ownerLock = acquireRuntimeOwnerLock(dataRoot)
  const releaseOnExit = () => {
    try {
      ownerLock.release()
    } catch (error) {
      console.error('[server] runtime owner lock release failed during exit:', error)
    }
  }
  process.once('exit', releaseOnExit)

  let store: RuntimeStore | undefined
  let telemetry: TurnTelemetry | undefined
  try {
    store = new RuntimeStore(join(dataRoot, 'runtime.sqlite'), {
      busyTimeoutMs: runtimeConfig.sqliteBusyTimeoutMs,
      eventRetentionCount: runtimeConfig.eventRetentionCount,
      maxQueuedTurnsPerSession: runtimeConfig.maxQueuedTurnsPerSession,
      maxQueuedIntentBytes: runtimeConfig.maxQueuedIntentBytes,
      maxQueuedBytesPerSession: runtimeConfig.maxQueuedBytesPerSession,
      maxAgentEventBytesPerTurn: runtimeConfig.maxAgentEventBytesPerTurn,
    })
    const events = new RuntimeEventHub()
    telemetry = new TurnTelemetry(runtimeConfig.observability)
    telemetry.setDiagnosticSink((entry) => {
      try {
        store!.recordTelemetryDiagnostic(
          entry.turnId,
          entry.diagnostic,
          entry.traceId,
          entry.spanId,
        )
      } catch (error) {
        console.warn(
          `[telemetry] failed to persist exporter diagnostic for turn ${entry.turnId}:`,
          error instanceof Error ? error.message : String(error),
        )
      }
    })
    const artifacts = new CanvasArtifactStore({
      maxCanvasProjectFileBytes: runtimeConfig.agentExecution.maxCanvasProjectFileBytes,
      maxCanvasProjectTotalBytes: runtimeConfig.agentExecution.maxCanvasProjectTotalBytes,
      maxCanvasProjectFiles: runtimeConfig.agentExecution.maxCanvasProjectFiles,
      maxRevisionsPerPage: runtimeConfig.maxCanvasRevisionsPerPage,
    })
    const runtimeState = new AgentRuntimeState()
    const canvasGenerations = new CanvasGenerationService({
      store,
      artifacts,
    })
    const coordinator = new RunCoordinator({
      store,
      runtimeState,
      events,
      config: runtimeConfig,
      runAgent: runDesignAgent,
      revisions: artifacts,
      canvasGenerations,
      telemetry,
    })
    return {
      runtimeStore: store,
      canvasArtifactStore: artifacts,
      canvasGenerationService: canvasGenerations,
      eventHub: events,
      sessionService: new SessionService(store),
      agentRuntimeState: runtimeState,
      runCoordinator: coordinator,
      turnTelemetry: telemetry,
      releaseRuntimeOwnership() {
        ownerLock.release()
        process.off('exit', releaseOnExit)
      },
    }
  } catch (error) {
    try {
      store?.close()
    } finally {
      void telemetry?.shutdown()
      ownerLock.release()
      process.off('exit', releaseOnExit)
    }
    throw error
  }
}

const runtimeContext = createRuntimeContext()

export const {
  runtimeStore,
  canvasArtifactStore,
  canvasGenerationService,
  eventHub,
  sessionService,
  agentRuntimeState,
  runCoordinator,
  turnTelemetry,
  releaseRuntimeOwnership,
} = runtimeContext
