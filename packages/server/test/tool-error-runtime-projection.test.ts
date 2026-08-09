import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { messageForToolErrorCode } from '@design-agent/shared'
import { RuntimeStore } from '../src/runtime-store.js'

let root = ''
let store: RuntimeStore

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'design-agent-tool-errors-'))
  store = new RuntimeStore(join(root, 'runtime.sqlite'))
})

afterEach(async () => {
  store.close()
  await rm(root, { recursive: true, force: true })
})

function activeTurn() {
  const session = store.createSession({
    title: 'Tool errors',
    workspacePath: join(root, 'workspace'),
  })
  const turn = store.admitTurn({
    sessionId: session.id,
    requestId: `request-${session.id}`,
    intent: {
      type: 'prompt',
      task: { kind: 'design', prompt: 'Build a page', skillId: 'od-craft' },
    },
  }).turn
  store.claimNextTurn(session.id)
  return { session, turn }
}

describe('RuntimeStore tool error projection', () => {
  it('serves the same classified error through live replay and bootstrap', () => {
    const { session, turn } = activeTurn()
    const raw = `ENOENT: open ${join(root, 'private.txt')} Authorization: Bearer provider-secret`
    const livePart = store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'read-part',
          type: 'tool',
          toolUseId: 'read-use',
          name: 'Read',
          state: {
            status: 'error',
            input: { file_path: join(root, 'private.txt') },
            error: raw,
          },
        },
      },
    })
    const liveError = store.recordAgentEvent(turn.id, {
      type: 'error',
      data: {
        scope: 'tool',
        toolUseId: 'read-use',
        error: {
          v: 1,
          code: 'TOOL_EXECUTION_FAILED',
          message: 'unclassified follow-up',
          attempt: 2,
        },
      },
    })

    const expected = {
      code: 'TOOL_RESOURCE_NOT_FOUND',
      error: messageForToolErrorCode('TOOL_RESOURCE_NOT_FOUND'),
      attempt: 2,
    }
    expect(livePart).toMatchObject({
      type: 'part.upsert',
      data: {
        part: {
          state: {
            code: expected.code,
            error: expected.error,
          },
        },
      },
    })
    expect(liveError).toMatchObject({
      type: 'error',
      data: {
        error: {
          code: expected.code,
          message: expected.error,
          attempt: expected.attempt,
        },
      },
    })
    expect(store.bootstrap(session.id).messages.at(-1)).toMatchObject({
      role: 'assistant',
      parts: [{ id: 'read-part', state: expect.objectContaining(expected) }],
    })

    const publicState = JSON.stringify({
      bootstrap: store.bootstrap(session.id),
      events: store.eventsAfter(session.id, 0),
    })
    expect(publicState).not.toContain(root)
    expect(publicState).not.toContain('private.txt')
    expect(publicState).not.toContain('provider-secret')
    expect(publicState).not.toContain('unclassified follow-up')
  })

  it('keeps an explicit error event authoritative when a generic part arrives later', () => {
    const { session, turn } = activeTurn()
    const liveError = store.recordAgentEvent(turn.id, {
      type: 'error',
      data: {
        scope: 'tool',
        toolUseId: 'write-use',
        error: {
          v: 1,
          code: 'TOOL_PATH_DENIED',
          message: `private policy output at ${join(root, 'outside.txt')}`,
        },
      },
    })
    const livePart = store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'write-part',
          type: 'tool',
          toolUseId: 'write-use',
          name: 'Write',
          state: {
            status: 'error',
            input: { file_path: 'project/index.html' },
            error: 'unknown failure',
          },
        },
      },
    })

    const expected = {
      code: 'TOOL_PATH_DENIED',
      error: messageForToolErrorCode('TOOL_PATH_DENIED'),
    }
    expect(liveError).toMatchObject({
      type: 'error',
      data: { error: { code: expected.code, message: expected.error } },
    })
    expect(livePart).toMatchObject({
      type: 'part.upsert',
      data: { part: { state: expected } },
    })
    expect(store.bootstrap(session.id).messages.at(-1)).toMatchObject({
      role: 'assistant',
      parts: [{ id: 'write-part', state: expected }],
    })
  })

  it('keeps an explicit error code authoritative when a different specific part arrives first', () => {
    const { session, turn } = activeTurn()
    store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'write-part',
          type: 'tool',
          toolUseId: 'write-use',
          name: 'Write',
          state: {
            status: 'error',
            input: { file_path: 'project/index.html' },
            error: 'ENOENT: no such file or directory',
          },
        },
      },
    })
    const liveError = store.recordAgentEvent(turn.id, {
      type: 'error',
      data: {
        scope: 'tool',
        toolUseId: 'write-use',
        error: {
          v: 1,
          code: 'TOOL_PATH_DENIED',
          message: 'private policy detail',
        },
      },
    })

    const expected = {
      code: 'TOOL_PATH_DENIED',
      error: messageForToolErrorCode('TOOL_PATH_DENIED'),
    }
    expect(liveError).toMatchObject({
      type: 'error',
      data: { error: { code: expected.code, message: expected.error } },
    })
    expect(store.bootstrap(session.id).messages.at(-1)).toMatchObject({
      role: 'assistant',
      parts: [{ id: 'write-part', state: expected }],
    })
  })

  it('preserves ordinary slash text through live projection and bootstrap persistence', () => {
    const { session, turn } = activeTurn()
    const description = 'KPI: 99.95% / 240ms / 3 / 48; filter: 全部/有事故'
    const livePart = store.recordAgentEvent(turn.id, {
      type: 'part.upsert',
      data: {
        messageId: turn.assistantMessageId,
        part: {
          id: 'task-create-part',
          type: 'tool',
          toolUseId: 'task-create-use',
          name: 'TaskCreate',
          state: {
            status: 'completed',
            input: { subject: 'Build report', description },
            output: 'Task #1 created',
          },
        },
      },
    })

    const expectedState = {
      status: 'completed',
      input: { subject: 'Build report', description },
      output: 'Task #1',
    }
    expect(livePart).toMatchObject({
      type: 'part.upsert',
      data: { part: { state: expectedState } },
    })
    expect(store.bootstrap(session.id).messages.at(-1)).toMatchObject({
      role: 'assistant',
      parts: [{ id: 'task-create-part', state: expectedState }],
    })
  })
})

describe('public tool text path redaction', () => {
  it.each([
    ['preserves https URLs', 'download https://example.com/assets/a.png', 'download https://example.com/assets/a.png'],
    ['preserves https URLs containing the workspace token', 'download https://example.com/workspace-root/a.png', 'download https://example.com/workspace-root/a.png'],
    ['preserves the virtual workspace alias', 'open /workspace/project/pages/index.html', 'open /workspace/project/pages/index.html'],
    ['maps the configured workspace root', 'open /workspace-root/project/pages/index.html', 'open /workspace/project/pages/index.html'],
    ['does not replace the workspace as a longer path suffix', 'open /private/workspace-root/project', 'open /private/workspace-root/project'],
    ['preserves spaced metric separators', '99.95% / 240ms / 3 / 48', '99.95% / 240ms / 3 / 48'],
    ['preserves compact metric separators', '99.95%/240ms/3/48', '99.95%/240ms/3/48'],
    ['preserves natural-language slash compounds', '全部/有事故', '全部/有事故'],
    ['preserves slash-separated navigation labels', '概览/事故/决策', '概览/事故/决策'],
    ['preserves slash-separated identifiers', 'INC-01/INC-02/INC-03', 'INC-01/INC-02/INC-03'],
    ['preserves root-relative HTTP routes', 'GET /api/health', 'GET /api/health'],
    ['does not guess path semantics in prose', 'compare /tmp with 读取路径/tmp', 'compare /tmp with 读取路径/tmp'],
    ['redacts a Windows drive path', 'failed C:/private/a.txt', 'failed [path]'],
    ['redacts a UNC path', 'failed \\\\server\\share\\a.txt', 'failed [path]'],
    ['redacts file URIs', 'failed file:///private/a.txt', 'failed [path]'],
  ])('%s', async (_name, input, expected) => {
    const { sanitizePublicToolText } = await import('../src/runtime-store.js')
    expect(sanitizePublicToolText(input, '/workspace-root', 1_000)).toBe(expected)
  })
})
