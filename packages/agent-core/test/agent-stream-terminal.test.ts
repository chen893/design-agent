import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const sdkMessages = vi.hoisted(() => [] as unknown[])

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const original = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()
  return {
    ...original,
    query: () => ({
      async *[Symbol.asyncIterator]() {
        for (const message of sdkMessages) yield message
      },
      interrupt: async () => {},
    }),
  }
})

describe('agent stream terminal contract', () => {
  let dataRoot = ''
  const previousDataRoot = process.env.DESIGN_AGENT_DATA_ROOT
  const previousLibrariesRoot = process.env.DESIGN_LIBRARIES_ROOT

  afterEach(() => {
    sdkMessages.length = 0
    if (dataRoot) rmSync(dataRoot, { recursive: true, force: true })
    dataRoot = ''
    if (previousDataRoot === undefined) delete process.env.DESIGN_AGENT_DATA_ROOT
    else process.env.DESIGN_AGENT_DATA_ROOT = previousDataRoot
    if (previousLibrariesRoot === undefined) delete process.env.DESIGN_LIBRARIES_ROOT
    else process.env.DESIGN_LIBRARIES_ROOT = previousLibrariesRoot
  })

  it('throws synchronously when an explicit Skill or design library has drifted away', async () => {
    dataRoot = mkdtempSync(join(tmpdir(), 'agent-resource-drift-'))
    process.env.DESIGN_AGENT_DATA_ROOT = dataRoot
    const librariesRoot = join(dataRoot, 'libraries')
    const workspacePath = join(dataRoot, 'workspace')
    mkdirSync(librariesRoot)
    mkdirSync(workspacePath)
    process.env.DESIGN_LIBRARIES_ROOT = librariesRoot
    const { runDesignAgent } = await import('../src/agent.js')
    const { DEFAULT_AGENT_EXECUTION_CONFIG } = await import('../src/agent-execution-config.js')
    const options = {
      sessionId: '00000000-0000-4000-8000-000000000001',
      taskKind: 'design' as const,
      userMessage: 'Build a page',
      workspacePath,
      assistantMessageId: '00000000-0000-4000-8000-000000000002',
      host: {
        emit: () => ({ accepted: true }),
        waitForUserAnswers: async () => [],
      },
      executionConfig: DEFAULT_AGENT_EXECUTION_CONFIG,
      onProviderSessionId: async () => {},
      onDone: () => {},
    }

    expect(() => runDesignAgent({ ...options, designSkillId: 'removed-skill' }))
      .toThrow(/Design Skill is not installed/)
    expect(() => runDesignAgent({ ...options, designLibrary: 'removed-library' }))
      .toThrow(/Design library not found/)
  })

  it('publishes and returns a failure when the provider stream ends without a result', async () => {
    dataRoot = mkdtempSync(join(tmpdir(), 'agent-stream-terminal-'))
    process.env.DESIGN_AGENT_DATA_ROOT = dataRoot
    const workspacePath = join(dataRoot, 'workspace')
    mkdirSync(workspacePath)
    const { runDesignAgent } = await import('../src/agent.js')
    const { DEFAULT_AGENT_EXECUTION_CONFIG } = await import('../src/agent-execution-config.js')
    const events: Array<{ type: string; data: unknown }> = []
    const onDone = vi.fn()

    const handle = runDesignAgent({
      sessionId: '00000000-0000-4000-8000-000000000001',
      taskKind: 'design',
      userMessage: 'Build a page',
      workspacePath,
      assistantMessageId: '00000000-0000-4000-8000-000000000002',
      host: {
        emit: (event) => {
          events.push(event)
          return { accepted: true }
        },
        waitForUserAnswers: async () => [],
      },
      executionConfig: DEFAULT_AGENT_EXECUTION_CONFIG,
      onProviderSessionId: async () => {},
      onDone,
    })

    await handle.settled

    expect(onDone).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed',
      failure: expect.objectContaining({ kind: 'provider_error' }),
    }))
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error',
      data: expect.objectContaining({ scope: 'run' }),
    }))
  })

  it('delivers one terminal failure when the host rejects event persistence', async () => {
    dataRoot = mkdtempSync(join(tmpdir(), 'agent-host-event-failure-'))
    process.env.DESIGN_AGENT_DATA_ROOT = dataRoot
    const workspacePath = join(dataRoot, 'workspace')
    mkdirSync(workspacePath)
    sdkMessages.push({
      type: 'stream_event',
      uuid: 'assistant-1',
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: 'Draft' },
      },
    })
    const { runDesignAgent } = await import('../src/agent.js')
    const { DEFAULT_AGENT_EXECUTION_CONFIG } = await import('../src/agent-execution-config.js')
    const emit = vi.fn(() => ({
      accepted: false as const,
      reason: 'event_budget_exceeded' as const,
      detail: 'turn event byte budget exhausted',
    }))
    const onDone = vi.fn()

    const handle = runDesignAgent({
      sessionId: '00000000-0000-4000-8000-000000000011',
      taskKind: 'design',
      userMessage: 'Build a page',
      workspacePath,
      assistantMessageId: '00000000-0000-4000-8000-000000000012',
      host: {
        emit,
        waitForUserAnswers: async () => [],
      },
      executionConfig: DEFAULT_AGENT_EXECUTION_CONFIG,
      onProviderSessionId: async () => {},
      onDone,
    })

    await handle.settled

    expect(emit).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed',
      failure: expect.objectContaining({
        kind: 'max_budget',
        message: '运行事件超过平台预算，本轮已停止',
      }),
    }))
  })
})
