import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import type { TurnIntent, TurnState } from '@design-agent/shared'
import { findDesignSkillReferences } from '../src/design-skill-usage'
import { createSkillsRouter } from '../src/routes/skills'
import type { RuntimeSessionRecord, RuntimeTurn } from '../src/runtime-records'

const TARGET_SKILL_ID = 'brand-x'
const OTHER_SKILL_ID = 'claude-design'
const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
})

describe('Design Skill reference protection', () => {
  it('finds a session-level selection even without turns', () => {
    const session = sessionRecord({ designSkillId: TARGET_SKILL_ID })
    const references = findDesignSkillReferences(storeFor(session, []), TARGET_SKILL_ID)

    expect(references).toEqual([{
      kind: 'session_selection',
      sessionId: session.id,
    }])
  })

  it('finds a queued prompt after the session selection has changed', () => {
    const session = sessionRecord({ designSkillId: OTHER_SKILL_ID })
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: 'Build a dashboard',
        skillId: TARGET_SKILL_ID,
      },
    })

    expect(findDesignSkillReferences(storeFor(session, [prompt]), TARGET_SKILL_ID))
      .toContainEqual({
        kind: 'turn_task',
        sessionId: session.id,
        turnId: prompt.id,
        state: 'queued',
      })
  })

  it.each([
    ['steer', { type: 'steer', text: 'Use a denser layout' } as const],
    ['recover', { type: 'recover', sourceTurnId: 'turn-1' } as const],
  ])('finds an active %s through its inherited prompt task', (_label, intent) => {
    const session = sessionRecord({ designSkillId: OTHER_SKILL_ID })
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: 'Build a dashboard',
        skillId: TARGET_SKILL_ID,
      },
    }, intent.type === 'recover' ? 'failed' : 'succeeded')
    const continuation = turn('turn-2', intent, 'running')

    expect(findDesignSkillReferences(storeFor(session, [prompt, continuation]), TARGET_SKILL_ID))
      .toContainEqual({
        kind: 'turn_task',
        sessionId: session.id,
        turnId: continuation.id,
        state: 'running',
      })
  })

  it('ignores terminal history after the session selection changes', () => {
    const session = sessionRecord({ designSkillId: OTHER_SKILL_ID })
    const prompt = turn('turn-1', {
      type: 'prompt',
      task: {
        kind: 'design',
        prompt: 'Build a dashboard',
        skillId: TARGET_SKILL_ID,
      },
    }, 'succeeded')

    expect(findDesignSkillReferences(storeFor(session, [prompt]), TARGET_SKILL_ID)).toEqual([])
  })

  it('returns HTTP 409 without uninstalling a referenced user Skill', async () => {
    const session = sessionRecord({ designSkillId: TARGET_SKILL_ID })
    let uninstallCalls = 0
    const app = express()
    app.use(express.json())
    app.use(createSkillsRouter({
      store: storeFor(session, []),
      listSkills: () => [{
        id: TARGET_SKILL_ID,
        name: TARGET_SKILL_ID,
        description: 'Test skill',
        label: TARGET_SKILL_ID,
        summary: 'Test skill',
        source: 'user',
        selectable: true,
        isDefault: false,
      }],
      uninstallSkill: () => {
        uninstallCalls += 1
        return { ok: true, path: '/unused' }
      },
    }))
    const server = app.listen(0)
    servers.push(server)
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo

    const response = await fetch(`http://127.0.0.1:${port}/skills/design/uninstall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skillId: TARGET_SKILL_ID }),
    })

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'SESSION_BUSY' } })
    expect(uninstallCalls).toBe(0)
  })
})

function sessionRecord(overrides: Partial<RuntimeSessionRecord> = {}): RuntimeSessionRecord {
  return {
    id: 'session-1',
    title: 'Test',
    createdAt: 1,
    updatedAt: 1,
    workspacePath: '/workspace',
    ...overrides,
  }
}

function turn(id: string, intent: TurnIntent, state: TurnState = 'queued'): RuntimeTurn {
  const terminal = state === 'succeeded' || state === 'failed'
  return {
    id,
    sessionId: 'session-1',
    admissionSeq: Number(id.split('-')[1]),
    requestId: `request-${id}`,
    intent,
    state,
    assistantMessageId: `assistant-${id}`,
    recoveryMode: state === 'failed' ? 'restart_with_context' : 'none',
    ...(state !== 'queued' ? { startedAt: 1 } : {}),
    ...(terminal ? { completedAt: 2 } : {}),
    ...(state === 'succeeded' ? { resultReason: 'success' as const } : {}),
    ...(state === 'failed' ? {
      resultReason: 'agent_error' as const,
      failure: { kind: 'agent_error' as const, message: 'failed' },
    } : {}),
    createdAt: 1,
  }
}

function storeFor(session: RuntimeSessionRecord, turns: RuntimeTurn[]) {
  return {
    listSessionRecords: () => [session],
    turnsForSession: (sessionId: string) => sessionId === session.id ? turns : [],
  }
}
