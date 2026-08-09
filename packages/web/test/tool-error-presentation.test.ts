import { describe, expect, it } from 'vitest'
import { mergeToolErrorState, toolError } from '@design-agent/shared'
import type { ToolPart } from '../src/types'
import { toolResultForDisplay } from '../src/features/chat/message/ToolRow'

describe('tool error presentation', () => {
  it('drops a previous tool output and displays only the structured error message', () => {
    const state = mergeToolErrorState({
      status: 'completed',
      input: {
        file_path: '/private/workspace/index.html',
        content: '<html>private draft</html>',
      },
      output: { request_id: 'provider-secret', result: 'raw provider output' },
    }, toolError('TOOL_PERMISSION_DENIED', '此操作需要写入权限'))
    const part: ToolPart = {
      id: 'part-1',
      type: 'tool',
      toolUseId: 'tool-1',
      name: 'Write',
      state,
    }

    expect(state).not.toHaveProperty('output')
    expect(toolResultForDisplay(part, true)).toBe('此操作需要写入权限')
  })
})
