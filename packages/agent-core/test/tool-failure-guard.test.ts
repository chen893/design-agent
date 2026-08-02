import { describe, expect, it } from 'vitest'
import {
  computeToolCallKey,
  ToolFailureGuard,
} from '../src/tool-failure-guard.js'

describe('ToolFailureGuard', () => {
  it('canonicalizes object key order', () => {
    expect(computeToolCallKey('Custom', { b: 2, a: 1 }))
      .toBe(computeToolCallKey('Custom', { a: 1, b: 2 }))
    expect(computeToolCallKey('Read', { file_path: '/a' }))
      .not.toBe(computeToolCallKey('Read', { file_path: '/b' }))
  })

  it('guides after two failures, denies the next two calls, and stops the fifth', () => {
    const guard = new ToolFailureGuard()
    const input = { file_path: '/workspace/missing.html' }

    expect(guard.recordFailure({
      toolName: 'Read', input, toolUseId: 'u1', kind: 'execution', error: 'ENOENT',
    })).toEqual({ action: 'allow' })
    const guided = guard.recordFailure({
      toolName: 'Read', input, toolUseId: 'u2', kind: 'execution', error: 'ENOENT',
    })
    expect(guided).toMatchObject({ action: 'guide', count: 2 })
    if (guided.action === 'guide') {
      expect(guided.context).toContain('ENOENT')
      expect(guided.context).toContain('已有工具结果中的确切路径')
    }
    expect(guard.beforeUse('Read', input, 'u3')).toMatchObject({ action: 'deny', count: 3 })
    expect(guard.beforeUse('Read', input, 'u4')).toMatchObject({ action: 'deny', count: 4 })
    expect(guard.beforeUse('Read', input, 'u5')).toMatchObject({ action: 'stop', count: 5 })
    expect(guard.isStopped).toBe(true)
  })

  it('does not let unrelated success clear a failure record', () => {
    const guard = new ToolFailureGuard()
    const failing = { file_path: '/workspace/missing.html' }
    guard.recordFailure({
      toolName: 'Read', input: failing, toolUseId: 'u1', kind: 'execution', error: 'ENOENT',
    })
    guard.recordSuccess('Read', { file_path: '/workspace/other.html' }, 'ok1')
    expect(guard.recordFailure({
      toolName: 'Read', input: failing, toolUseId: 'u2', kind: 'execution', error: 'ENOENT',
    })).toMatchObject({ action: 'guide', count: 2 })
  })

  it('clears failures after the same call succeeds', () => {
    const guard = new ToolFailureGuard()
    const input = { file_path: '/workspace/page.html' }
    guard.recordFailure({
      toolName: 'Read', input, toolUseId: 'u1', kind: 'execution', error: 'ENOENT',
    })
    guard.recordSuccess('Read', input, 'ok1')
    expect(guard.beforeUse('Read', input, 'u2')).toEqual({ action: 'allow' })
  })

  it('deduplicates terminal observations by toolUseId', () => {
    const guard = new ToolFailureGuard()
    const args = {
      toolName: 'Bash',
      input: { command: 'node script.mjs' },
      toolUseId: 'same',
      kind: 'execution' as const,
      error: 'command failed with exit code 1',
    }
    guard.recordFailure(args)
    guard.recordFailure(args)
    expect(guard.failureCount).toBe(1)
  })

  it('stops at the query-wide failure limit', () => {
    const guard = new ToolFailureGuard({ totalFailureLimit: 3 })
    for (let i = 0; i < 2; i += 1) {
      guard.recordFailure({
        toolName: 'Read',
        input: { file_path: `/workspace/${i}.html` },
        toolUseId: `u${i}`,
        kind: 'execution',
        error: 'ENOENT',
      })
    }
    expect(guard.recordFailure({
      toolName: 'Read',
      input: { file_path: '/workspace/last.html' },
      toolUseId: 'last',
      kind: 'execution',
      error: 'ENOENT',
    })).toMatchObject({ action: 'stop', count: 3 })
  })

  it('records without changing behavior in observe mode', () => {
    const guard = new ToolFailureGuard({ mode: 'observe', totalFailureLimit: 2 })
    const input = { file_path: '/workspace/missing.html' }
    expect(guard.recordFailure({
      toolName: 'Read', input, toolUseId: 'u1', kind: 'execution', error: 'ENOENT',
    })).toEqual({ action: 'allow' })
    expect(guard.recordFailure({
      toolName: 'Read', input, toolUseId: 'u2', kind: 'execution', error: 'ENOENT',
    })).toEqual({ action: 'allow' })
    expect(guard.beforeUse('Read', input, 'u3')).toEqual({ action: 'allow' })
    expect(guard.failureCount).toBe(2)
  })
})
