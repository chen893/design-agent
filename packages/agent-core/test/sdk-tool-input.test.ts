import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SSEEvent, ToolPart } from '@design-agent/shared'
import { createDesignProject } from '../src/host-contract-scaffold.js'
import { handleSDKMessage, type SdkMessageContext } from '../src/sdk-message-handler.js'

function createCtx(onEvent: (e: SSEEvent) => void): SdkMessageContext {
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
    streamAssistantUuid: { current: null },
    promptQueue: { enqueue: () => true, done: () => {}, noteResult: () => {} },
    projectDeviceType: { current: 'desktop' },
    turnSummary: { current: '' },
    claudeSessionId: { current: null },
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
