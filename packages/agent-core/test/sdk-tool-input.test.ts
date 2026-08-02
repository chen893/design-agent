import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SSEEvent, ToolPart } from '@design-agent/shared'
import { createDesignProject } from '../src/host-contract-scaffold.js'
import { handleSDKMessage, type SdkMessageContext } from '../src/sdk-message-handler.js'

function createCtx(
  onEvent: (e: SSEEvent) => void,
  onToolControlStreamClosed: SdkMessageContext['onToolControlStreamClosed'] = () => {},
): SdkMessageContext {
  return {
    designSessionId: 's1',
    assistantMessageId: 'a1',
    onEvent,
    onClaudeSessionId: () => {},
    generatedFiles: new Map(),
    workspacePath: '/tmp/ws',
    toolUseMap: new Map(),
    toolPartIds: new Map(),
    toolInputMap: new Map(),
    streamPartIds: new Map(),
    reasoningStartedAt: new Map(),
    reportedToolErrorIds: new Set(),
    streamAssistantUuid: { current: null },
    promptQueue: { noteResult: () => {} },
    projectDeviceType: { current: 'desktop' },
    turnSummary: { current: '' },
    claudeSessionId: { current: null },
    onToolControlStreamClosed,
  }
}

describe('live tool_result preserves tool input', () => {
  let root = ''

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = ''
  })

  it('keeps file_path after tool_result upsert', async () => {
    const upserts: ToolPart[] = []
    const ctx = createCtx((e) => {
      if (e.type === 'part.upsert' && e.data.part.type === 'tool') {
        upserts.push(e.data.part)
      }
    })

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'a1',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'create-project.md' } },
          ],
        },
      } as any,
      ctx,
    )

    await handleSDKMessage(
      {
        type: 'user',
        uuid: 'u1',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tu1', content: 'file body', is_error: false },
          ],
        },
      } as any,
      ctx,
    )

    expect(upserts.length).toBeGreaterThanOrEqual(2)
    const completed = upserts[upserts.length - 1]!
    expect(completed.state.status).toBe('completed')
    expect(completed.state.input).toEqual({ file_path: 'create-project.md' })
  })

  it('projects a cancelled AskUserQuestion as stopped instead of failed', async () => {
    const upserts: ToolPart[] = []
    const errors: SSEEvent[] = []
    const ctx = createCtx((event) => {
      if (event.type === 'part.upsert' && event.data.part.type === 'tool') {
        upserts.push(event.data.part)
      }
      if (event.type === 'error') errors.push(event)
    })

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'a-question',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_use',
            id: 'tu-question',
            name: 'AskUserQuestion',
            input: { questions: [{ question: 'Pick one' }] },
          }],
        },
      } as any,
      ctx,
    )

    await handleSDKMessage(
      {
        type: 'user',
        uuid: 'u-question',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: 'tu-question',
            content: 'User cancelled the questions',
            is_error: true,
          }],
        },
      } as any,
      ctx,
    )

    expect(upserts.at(-1)?.state.status).toBe('stopped')
    expect(errors).toHaveLength(0)
  })

  it('projects a timed-out AskUserQuestion as stopped instead of failed', async () => {
    const upserts: ToolPart[] = []
    const errors: SSEEvent[] = []
    const ctx = createCtx((event) => {
      if (event.type === 'part.upsert' && event.data.part.type === 'tool') {
        upserts.push(event.data.part)
      }
      if (event.type === 'error') errors.push(event)
    })

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'a-timeout',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_use',
            id: 'tu-timeout',
            name: 'AskUserQuestion',
            input: { questions: [{ question: 'Pick one' }] },
          }],
        },
      } as any,
      ctx,
    )

    await handleSDKMessage(
      {
        type: 'user',
        uuid: 'u-timeout',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: 'tu-timeout',
            content: 'ASK_USER_TIMEOUT: No answer was received before the application timeout.',
            is_error: true,
          }],
        },
      } as any,
      ctx,
    )

    expect(upserts.at(-1)?.state.status).toBe('stopped')
    expect(errors).toHaveLength(0)
  })

  it('stops a tool and escalates once when the SDK control stream is closed', async () => {
    const upserts: ToolPart[] = []
    const errors: SSEEvent[] = []
    const controlFailures: Array<{ toolUseId: string; toolName: string; detail: string }> = []
    const ctx = createCtx((event) => {
      if (event.type === 'part.upsert' && event.data.part.type === 'tool') {
        upserts.push(event.data.part)
      }
      if (event.type === 'error') errors.push(event)
    }, (toolUseId, toolName, detail) => {
      controlFailures.push({ toolUseId, toolName, detail })
    })

    await handleSDKMessage({
      type: 'assistant',
      uuid: 'a-stream-closed',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'write-stream-closed',
          name: 'Write',
          input: { file_path: '/tmp/ws/pages/home.html', content: '<main />' },
        }],
      },
    } as any, ctx)

    await handleSDKMessage({
      type: 'user',
      uuid: 'u-stream-closed',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'write-stream-closed',
          content: 'Tool permission request failed: Error: Stream closed',
          is_error: true,
        }],
      },
    } as any, ctx)

    expect(upserts.at(-1)?.state.status).toBe('stopped')
    expect(errors).toHaveLength(0)
    expect(controlFailures).toEqual([{
      toolUseId: 'write-stream-closed',
      toolName: 'Write',
      detail: 'Tool permission request failed: Error: Stream closed',
    }])
  })

  it('keeps Bash command after tool_result upsert', async () => {
    const upserts: ToolPart[] = []
    const ctx = createCtx((e) => {
      if (e.type === 'part.upsert' && e.data.part.type === 'tool') {
        upserts.push(e.data.part)
      }
    })

    const command =
      'mkdir -p /workspace/design-agent/assets /workspace/design-agent/pages /workspace/design-agent/partials'

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'a1',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tu2', name: 'Bash', input: { command } }],
        },
      } as any,
      ctx,
    )

    await handleSDKMessage(
      {
        type: 'user',
        uuid: 'u2',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu2', content: '', is_error: false }],
        },
      } as any,
      ctx,
    )

    const completed = upserts[upserts.length - 1]!
    expect(completed.state.status).toBe('completed')
    expect(completed.state.input).toEqual({ command })
  })

  it('does not emit a second error for a tool denial already reported by hooks', async () => {
    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))
    ctx.reportedToolErrorIds.add('denied-1')

    await handleSDKMessage({
      type: 'assistant',
      uuid: 'a-denied',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'denied-1',
          name: 'Bash',
          input: { command: 'ls /outside' },
        }],
      },
    } as any, ctx)

    await handleSDKMessage({
      type: 'user',
      uuid: 'u-denied',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'denied-1',
          content: 'permission denied',
          is_error: true,
        }],
      },
    } as any, ctx)

    expect(events.filter((event) => event.type === 'error')).toHaveLength(0)
  })

  it('only publishes a generated page after Write succeeds on disk', async () => {
    root = mkdtempSync(join(tmpdir(), 'write-canvas-'))
    const workspacePath = join(root, 'workspace')
    const pagePath = join(workspacePath, 'pages', 'index.html')
    mkdirSync(join(workspacePath, 'pages'), { recursive: true })
    writeFileSync(pagePath, '<!doctype html><html><body><main></main></body></html>')

    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))
    ctx.workspacePath = workspacePath
    const html = '<!doctype html><html><head><title>Ready</title></head><body><main><h1>Ready</h1></main></body></html>'

    await handleSDKMessage({
      type: 'assistant',
      uuid: 'write-proposal',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'write-1',
          name: 'Write',
          input: { file_path: pagePath, content: html },
        }],
      },
    } as any, ctx)

    expect(events.some((event) => event.type === 'canvas.page_generated')).toBe(false)

    await handleSDKMessage({
      type: 'user',
      uuid: 'write-denied',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'write-1',
          content: 'File has not been read yet',
          is_error: true,
        }],
      },
    } as any, ctx)

    expect(events.some((event) => event.type === 'canvas.page_generated')).toBe(false)

    writeFileSync(pagePath, html)
    await handleSDKMessage({
      type: 'assistant',
      uuid: 'write-proposal-2',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'write-2',
          name: 'Write',
          input: { file_path: pagePath, content: html },
        }],
      },
    } as any, ctx)
    await handleSDKMessage({
      type: 'user',
      uuid: 'write-success',
      session_id: 'c1',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'write-2', content: 'ok', is_error: false }],
      },
    } as any, ctx)

    const generated = events.filter((event) => event.type === 'canvas.page_generated')
    expect(generated).toHaveLength(1)
    expect(generated[0]?.data).toMatchObject({ pageId: 'page-index', html })
  })

  it('emits the complete mobile canvas inventory after create_design_project', async () => {
    root = mkdtempSync(join(tmpdir(), 'host-tool-canvas-'))
    const workspacePath = join(root, 'workspace')
    mkdirSync(workspacePath)
    const created = createDesignProject({
      workspacePath,
      projectName: 'mobile-app',
      deviceType: 'mobile',
      pages: [
        { slug: 'home', title: 'Home' },
        { slug: 'stats', title: 'Stats' },
      ],
    })
    expect(created.ok).toBe(true)

    const events: SSEEvent[] = []
    const ctx = createCtx((event) => events.push(event))
    ctx.workspacePath = workspacePath

    await handleSDKMessage(
      {
        type: 'assistant',
        uuid: 'a-create',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_use',
            id: 'tu-create',
            name: 'mcp__host__create_design_project',
            input: { workspace_path: workspacePath, project_name: 'mobile-app', device_type: 'mobile' },
          }],
        },
      } as any,
      ctx,
    )

    await handleSDKMessage(
      {
        type: 'user',
        uuid: 'u-create',
        session_id: 'c1',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu-create', content: 'ok', is_error: false }],
        },
      } as any,
      ctx,
    )

    const generating = events.filter(
      (event): event is Extract<SSEEvent, { type: 'canvas.page_generating' }> => (
        event.type === 'canvas.page_generating'
      ),
    )
    expect(generating).toHaveLength(2)
    expect(generating.map((event) => event.data.pageId).sort()).toEqual(['page-home', 'page-stats'])
    expect(generating.every((event) => event.data.deviceType === 'mobile')).toBe(true)
    expect(ctx.projectDeviceType.current).toBe('mobile')
  })
})
