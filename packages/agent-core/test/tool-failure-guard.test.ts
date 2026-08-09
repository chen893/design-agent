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

  it('uses the complete Write content when identifying a call', () => {
    const sharedPrefix = 'a'.repeat(3_000)
    expect(computeToolCallKey('Write', {
      file_path: '/workspace/page.html',
      content: `${sharedPrefix}first`,
    })).not.toBe(computeToolCallKey('Write', {
      file_path: '/workspace/page.html',
      content: `${sharedPrefix}second`,
    }))
  })

  it('uses Edit replacement content when identifying a call', () => {
    expect(computeToolCallKey('Edit', {
      file_path: '/workspace/page.html',
      old_string: 'before',
      new_string: 'after one',
    })).not.toBe(computeToolCallKey('Edit', {
      file_path: '/workspace/page.html',
      old_string: 'before',
      new_string: 'after two',
    }))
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

  it('stops repeated failures that are rejected before execution', () => {
    const guard = new ToolFailureGuard({ stopAt: 3 })
    const args = {
      toolName: 'Write',
      input: { file_path: '/outside/page.html', content: 'page' },
      kind: 'permission' as const,
      error: 'path denied: outside workspace',
    }

    expect(guard.recordFailure({ ...args, toolUseId: 'u1' })).toEqual({ action: 'allow' })
    expect(guard.recordFailure({ ...args, toolUseId: 'u2' }))
      .toMatchObject({ action: 'guide', count: 2 })
    expect(guard.recordFailure({ ...args, toolUseId: 'u3' }))
      .toMatchObject({ action: 'stop', count: 3 })
    expect(guard.isStopped).toBe(true)
  })

  it('does not let an unrelated successful operation erase a failure window', () => {
    const guard = new ToolFailureGuard()
    const failing = { file_path: '/workspace/missing.html' }
    guard.recordFailure({
      toolName: 'Read', input: failing, toolUseId: 'u1', kind: 'execution', error: 'ENOENT',
    })
    guard.recordSuccess('Read', { file_path: '/workspace/other.html' }, 'ok1')
    expect(guard.recordFailure({
      toolName: 'Read', input: failing, toolUseId: 'u2', kind: 'execution', error: 'ENOENT',
    })).toMatchObject({ action: 'guide', count: 2 })
    expect(guard.beforeUse('Read', failing, 'u3')).toMatchObject({ action: 'deny', count: 3 })
    expect(guard.failureCount).toBe(3)
  })

  it('clears failures after the same call succeeds', () => {
    const guard = new ToolFailureGuard()
    const input = { file_path: '/workspace/page.html' }
    guard.recordFailure({
      toolName: 'Read', input, toolUseId: 'u1', kind: 'execution', error: 'ENOENT',
    })
    guard.recordSuccess('Read', input, 'ok1')
    expect(guard.beforeUse('Read', input, 'u2')).toEqual({ action: 'allow' })
    expect(guard.failureCount).toBe(0)
  })

  it('tracks unrelated operations independently', () => {
    const guard = new ToolFailureGuard()
    const first = { file_path: '/workspace/first.html' }
    const second = { file_path: '/workspace/second.html' }

    guard.recordFailure({
      toolName: 'Read', input: first, toolUseId: 'u1', kind: 'execution', error: 'ENOENT',
    })
    guard.recordFailure({
      toolName: 'Read', input: second, toolUseId: 'u2', kind: 'execution', error: 'ENOENT',
    })
    expect(guard.recordFailure({
      toolName: 'Read', input: first, toolUseId: 'u3', kind: 'execution', error: 'ENOENT',
    })).toMatchObject({ action: 'guide', count: 2 })
    expect(guard.beforeUse('Read', second, 'u4')).toEqual({ action: 'allow' })
    expect(guard.failureCount).toBe(2)
  })

  it('counts changed calls against the same semantic operation without blocking remediation', () => {
    const guard = new ToolFailureGuard({ stopAt: 4 })
    const first = { file_path: '/workspace/page.html', content: 'first attempt' }
    const second = { file_path: '/workspace/page.html', content: 'second attempt' }
    const third = { file_path: '/workspace/page.html', content: 'third attempt' }

    guard.recordFailure({
      toolName: 'Write', input: first, toolUseId: 'u1', kind: 'execution', error: 'invalid HTML',
    })
    expect(guard.beforeUse('Write', second, 'u2')).toEqual({ action: 'allow' })
    expect(guard.recordFailure({
      toolName: 'Write', input: second, toolUseId: 'u2', kind: 'execution', error: 'invalid HTML',
    })).toMatchObject({ action: 'guide', count: 2 })

    guard.recordSuccess('Read', { file_path: '/workspace/page.html' }, 'read-ok')
    expect(guard.beforeUse('Write', first, 'u3')).toMatchObject({ action: 'deny', count: 3 })
    expect(guard.beforeUse('Write', third, 'u4')).toEqual({ action: 'allow' })
    expect(guard.recordFailure({
      toolName: 'Write', input: third, toolUseId: 'u4', kind: 'execution', error: 'invalid HTML',
    })).toMatchObject({ action: 'stop', count: 4 })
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

  it('does not stop after many unrelated failures', () => {
    const guard = new ToolFailureGuard({ stopAt: 3 })
    for (let i = 0; i < 20; i += 1) {
      expect(guard.recordFailure({
        toolName: 'Read',
        input: { file_path: `/workspace/${i}.html` },
        toolUseId: `u${i}`,
        kind: 'execution',
        error: 'ENOENT',
      })).toEqual({ action: 'allow' })
    }
    expect(guard.isStopped).toBe(false)
    expect(guard.failureCount).toBe(1)
  })

  it('records without changing behavior in observe mode', () => {
    const guard = new ToolFailureGuard({ mode: 'observe' })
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
