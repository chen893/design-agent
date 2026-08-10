import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentEvent, DesignDeviceType } from '@design-agent/shared'
import type { AgentExecutionConfig } from './agent-execution-config.js'
import type {
  AbortReason,
  AgentRunDoneResult,
  AgentRunResultBase,
} from './agent-run-types.js'
import {
  AgentTerminalLatch,
  type AgentRunFailure,
} from './agent-terminal.js'
import { HostCompletionGate } from './host-completion.js'
import type { AgentHost } from './host.js'
import { handleSDKMessage, type SdkMessageContext } from './sdk-message-handler.js'
import type { PromptQueue } from './prompt-queue.js'
import { SdkRunProgressTracker } from './sdk-run-progress.js'
import {
  scanAndEmitPageGenerated,
  type CanvasScannerLimits,
} from './workspace-scanner.js'

export interface ConsumeStreamArgs {
  q: AsyncIterable<SDKMessage> & {
    streamInput: (stream: AsyncIterable<any>) => Promise<void>
    interrupt?: () => Promise<unknown>
  }
  sessionId: string
  assistantMessageId: string
  workspacePath: string
  generatedFiles: Map<string, string>
  toolUseMap: Map<string, string>
  toolPartIds: Map<string, string>
  toolInputMap: Map<string, Record<string, unknown>>
  streamParts: SdkMessageContext['streamParts']
  reasoningStartedAt: Map<string, number>
  reportedToolErrorIds: Set<string>
  projectDeviceType: { current: DesignDeviceType }
  canvasScannerLimits: CanvasScannerLimits
  publishableCanvasPaths: () => ReadonlySet<string>
  waitingForUser: { current: boolean }
  host: AgentHost
  providerSessionIdRef: { current: string | null }
  designTaskContextIdentity?: string
  terminalLatch: AgentTerminalLatch
  completionGate: HostCompletionGate
  onProviderSessionId: (providerSessionId: string) => void | Promise<void>
  promptQueue: PromptQueue
  getInterruptReason: () => AbortReason | null
  onInterrupt: (reason: AbortReason) => void
  getToolLoopFailure: () => string | null
  executionConfig: AgentExecutionConfig
  progressTracker: SdkRunProgressTracker
}

export function consumeMessageStream(args: ConsumeStreamArgs): Promise<AgentRunDoneResult> {
  const {
    q, sessionId, assistantMessageId, workspacePath, generatedFiles, toolUseMap,
    toolPartIds, toolInputMap, streamParts, reasoningStartedAt, reportedToolErrorIds,
    projectDeviceType, canvasScannerLimits, publishableCanvasPaths,
    waitingForUser, host, providerSessionIdRef, terminalLatch, completionGate,
    onProviderSessionId,
    promptQueue, getInterruptReason, onInterrupt, getToolLoopFailure,
    executionConfig, progressTracker,
  } = args

  const onEvent = (event: AgentEvent) => host.emit(event)
  const streamAssistantUuid = { current: null as string | null }
  const loggedStreamKinds = new Set<string>()

  const recordRunFailure = (failure: AgentRunFailure): boolean => {
    if (!terminalLatch.fail(failure)) return false
    host.emit({
      type: 'error',
      data: {
        scope: 'run',
        error: {
          v: 1,
          code: failure.kind === 'tool_loop' ? 'AGENT_TOOL_LOOP' : 'AGENT_FAILED',
          message: failure.message,
        },
      },
    })
    return true
  }

  const onToolControlStreamClosed = (
    toolUseId: string,
    toolName: string,
    detail: string,
  ): void => {
    if (getInterruptReason() !== null) return
    const failure: AgentRunFailure = {
      kind: 'control_stream',
      message: '工具授权连接已中断，本轮已停止',
      detail,
    }
    if (!recordRunFailure(failure)) return
    console.error(
      `[agent] SDK control stream closed during ${toolName} (${toolUseId}); stopping query`,
    )
    onInterrupt('error')
  }

  const scanTimer = setInterval(() => {
    const newCount = scanAndEmitPageGenerated(
      workspacePath,
      generatedFiles,
      onEvent,
      projectDeviceType.current,
      executionConfig,
      publishableCanvasPaths(),
    )
    if (newCount > 0) {
      console.log(`[agent:periodic-scan] found ${newCount} new HTML file(s)`)
    }
  }, executionConfig.canvasScanIntervalMs)

  const watchdogTimer = setInterval(() => {
    if (progressTracker.poll(waitingForUser.current).hardStalled) {
      const idleMs = Date.now() - progressTracker.lastProgressAt
      console.error(
        `[agent:watchdog] no progress for ${Math.round(idleMs / 1000)}s, aborting session ${sessionId}`,
      )
      recordRunFailure({
        kind: 'watchdog',
        message: '长时间无进展，已自动停止',
        detail: `${Math.round(idleMs / 1000)}s without SDK activity`,
      })
      args.onInterrupt('watchdog')
    }
  }, executionConfig.watchdogPollIntervalMs)

  const resultBase = (): AgentRunResultBase => ({
    ...(providerSessionIdRef.current ? { providerSessionId: providerSessionIdRef.current } : {}),
    ...(args.designTaskContextIdentity
      ? { providerContextIdentity: args.designTaskContextIdentity }
      : {}),
  })

  const donePayload = (): AgentRunDoneResult => {
    const reason = getInterruptReason()
    if (reason === 'user' || reason === 'superseded' || reason === 'shutdown') {
      return { ...resultBase(), status: 'interrupted', reason }
    }
    const terminal = terminalLatch.current
    if (terminal?.status === 'failed') {
      return {
        ...resultBase(),
        status: 'failed',
        failure: terminal.failure,
        summary: terminal.failure.message,
      }
    }
    if (terminal?.status === 'succeeded') {
      return { ...resultBase(), status: 'succeeded', summary: terminal.summary }
    }
    const failure: AgentRunFailure = {
      kind: 'provider_error',
      message: '模型连接结束但没有返回终态',
    }
    recordRunFailure(failure)
    return { ...resultBase(), status: 'failed', failure, summary: failure.message }
  }

  return (async () => {
    try {
      for await (const message of q) {
        progressTracker.observe(message)
        if (message.type === 'stream_event') {
          const event = (message as {
            event?: { type?: string; delta?: { type?: string } }
          }).event
          const key = event?.delta?.type || event?.type || 'stream_event'
          if (!loggedStreamKinds.has(key)) {
            loggedStreamKinds.add(key)
            console.log(`[agent:stream] saw ${key} session=${sessionId}`)
          }
        }
        await handleSDKMessage(message, {
          designSessionId: sessionId,
          assistantMessageId,
          onEvent,
          onProviderSessionId,
          generatedFiles,
          workspacePath,
          toolUseMap,
          toolPartIds,
          toolInputMap,
          streamParts,
          reasoningStartedAt,
          reportedToolErrorIds,
          streamAssistantUuid,
          promptQueue,
          projectDeviceType,
          canvasScannerLimits,
          publishableCanvasPaths,
          providerSessionId: providerSessionIdRef,
          terminalLatch,
          completionGate,
          getInterruptReason,
          getToolLoopFailure,
          onToolControlStreamClosed,
        })
      }
      console.log(`[agent] SDK query completed for session ${sessionId}`)
      console.log(
        `[agent] tracked canvas files: ${Array.from(generatedFiles.keys()).join(', ') || 'none'}`,
      )
      const reason = getInterruptReason()
      if (reason === 'user' || reason === 'superseded' || reason === 'shutdown') {
        console.log(`[agent] SDK query stopped by ${reason} for session ${sessionId}`)
      }
      return donePayload()
    } catch (error) {
      const failure = error as Error & { name?: string }
      const reason = getInterruptReason()

      if (getToolLoopFailure()) {
        console.log(`[agent] SDK query stopped by tool failure guard for session ${sessionId}`)
      } else if (reason !== null) {
        console.log(`[agent] SDK query stopped by ${reason} for session ${sessionId} (via exception)`)
      } else {
        console.error(`[agent] SDK query error for session ${sessionId}:`, failure.message)
        recordRunFailure({
          kind: 'agent_error',
          message: 'Agent 执行失败',
          detail: failure.message,
        })
      }
      return donePayload()
    } finally {
      clearInterval(watchdogTimer)
      clearInterval(scanTimer)
      promptQueue.done()
    }
  })()
}
