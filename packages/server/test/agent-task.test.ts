import { describe, expect, it } from 'vitest'
import type { TurnIntent } from '@design-agent/shared'
import {
  RESTART_CONTEXT_TRUNCATION_MARKER,
  buildAgentTask,
} from '../src/agent-task'
import type { RuntimeTurn } from '../src/runtime-records'

function turn(
  id: string,
  intent: TurnIntent,
  overrides: Partial<RuntimeTurn> = {},
): RuntimeTurn {
  return {
    id,
    sessionId: 'session-1',
    admissionSeq: Number(id.replace(/\D/g, '')) || 1,
    requestId: `request-${id}`,
    intent,
    state: 'queued',
    assistantMessageId: `assistant-${id}`,
    recoveryMode: 'none',
    createdAt: Number(id.replace(/\D/g, '')) || 1,
    ...overrides,
  }
}

describe('buildAgentTask', () => {
  it('keeps a direct prompt and its explicit task selection unchanged', () => {
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: 'Build the dashboard',
        skillId: 'od-craft',
        designLibraryId: 'library-1',
      },
    })

    expect(buildAgentTask(prompt, [prompt])).toEqual({
      taskKind: 'design',
      prompt: 'Build the dashboard',
      skillId: 'od-craft',
      designLibraryId: 'library-1',
    })
  })

  it('sends only the new direction when the provider conversation can resume', () => {
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: { kind: 'design', prompt: 'Build the dashboard', skillId: 'od-craft' },
    })
    const steer = turn(
      'turn-2',
      { type: 'steer', text: 'Use a denser table' },
      { providerSessionId: 'provider-1' },
    )

    expect(buildAgentTask(steer, [prompt, steer])).toMatchObject({
      taskKind: 'design',
      skillId: 'od-craft',
      prompt: 'Use a denser table',
    })
  })

  it('rebuilds the original request and every direction when no provider session exists', () => {
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: { kind: 'design', prompt: 'Build the dashboard', skillId: 'od-craft' },
    })
    const firstSteer = turn('turn-2', { type: 'steer', text: 'Use a denser table' })
    const secondSteer = turn('turn-3', { type: 'steer', text: 'Keep filters visible' })

    const task = buildAgentTask(secondSteer, [prompt, firstSteer, secondSteer])

    expect(task.prompt).toContain('Original request:\nBuild the dashboard')
    expect(task.prompt).toContain('1. Use a denser table')
    expect(task.prompt).toContain('2. Keep filters visible')
    expect(task.prompt.match(/Keep filters visible/g)).toHaveLength(1)
  })

  it('gives recovery a concrete failure and task context without creating a fake user message', () => {
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: { kind: 'skill_authoring', prompt: 'Create a healthcare UI skill' },
    }, {
      state: 'failed',
      recoveryMode: 'restart_with_context',
      failure: {
        kind: 'start_failed',
        message: 'Sandbox unavailable',
        detail: 'platform sandbox did not start',
      },
    })
    const recovery = turn('turn-2', { type: 'recover', sourceTurnId: prompt.id })

    const task = buildAgentTask(recovery, [prompt, recovery])

    expect(task.taskKind).toBe('skill_authoring')
    expect(task.prompt).toContain('Create a healthcare UI skill')
    expect(task.prompt).toContain('Previous failure (start_failed): Sandbox unavailable')
    expect(task.prompt).not.toContain('platform sandbox did not start')
  })

  it('replays answered user decisions when provider context is unavailable', () => {
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: { kind: 'design', prompt: 'Build the dashboard', skillId: 'od-craft' },
    })
    const steer = turn('turn-2', { type: 'steer', text: 'Finish the details' })

    const task = buildAgentTask(steer, [prompt, steer], [{
      id: 'question-1',
      turnId: prompt.id,
      items: [{ id: 'item-1', question: 'Choose density' }],
      answers: [{ itemId: 'item-1', values: ['Compact'] }],
    }])

    expect(task.prompt).toContain('Answered user decisions:')
    expect(task.prompt).toContain('Choose density')
    expect(task.prompt).toContain('Compact')
  })

  it('uses a short internal continuation when the provider conversation can resume', () => {
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: { kind: 'design', prompt: 'Build the dashboard', skillId: 'od-craft' },
    }, {
      state: 'interrupted',
      recoveryMode: 'resume',
      providerSessionId: 'provider-1',
    })
    const recovery = turn(
      'turn-2',
      { type: 'recover', sourceTurnId: prompt.id },
      { providerSessionId: 'provider-1' },
    )

    const task = buildAgentTask(recovery, [prompt, recovery])

    expect(task.prompt).toContain('<runtime_recovery>')
    expect(task.prompt).not.toContain('Build the dashboard')
  })

  it('uses a UTF-8 byte budget while retaining the original request and latest direction', () => {
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: { kind: 'design', prompt: '创建运营仪表盘', skillId: 'od-craft' },
    })
    const oldDirection = turn('turn-2', {
      type: 'steer',
      text: '删除这条较旧方向'.repeat(100),
    })
    const latestDirection = turn('turn-3', {
      type: 'steer',
      text: '保留最新方向',
    })
    const required = buildAgentTask(latestDirection, [prompt, latestDirection], [], {
      maxRestartContextBytes: 100_000,
      sourceTruncated: true,
    }).prompt
    const maxRestartContextBytes = Buffer.byteLength(required, 'utf8')

    const task = buildAgentTask(
      latestDirection,
      [prompt, oldDirection, latestDirection],
      [],
      { maxRestartContextBytes },
    )

    expect(Buffer.byteLength(task.prompt, 'utf8')).toBeLessThanOrEqual(maxRestartContextBytes)
    expect(task.prompt).toContain('创建运营仪表盘')
    expect(task.prompt).toContain('保留最新方向')
    expect(task.prompt).not.toContain('删除这条较旧方向')
    expect(task.prompt).toContain(RESTART_CONTEXT_TRUNCATION_MARKER)
  })

  it('fails explicitly when a byte limit cannot retain mandatory restart context', () => {
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: { kind: 'design', prompt: 'Build the dashboard', skillId: 'od-craft' },
    })
    const latestDirection = turn('turn-2', {
      type: 'steer',
      text: 'Keep the latest direction',
    })
    const required = buildAgentTask(latestDirection, [prompt, latestDirection], [], {
      maxRestartContextBytes: 100_000,
      sourceTruncated: true,
    }).prompt

    expect(() => buildAgentTask(latestDirection, [prompt, latestDirection], [], {
      maxRestartContextBytes: Buffer.byteLength(required, 'utf8') - 1,
      sourceTruncated: true,
    })).toThrow(/cannot preserve the original request and latest direction/)
  })
})
