import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionDir } from '@design-agent/agent-core'
import { SessionService } from '../src/session-service'

let dataRoot = ''
let previousDataRoot: string | undefined

beforeEach(async () => {
  previousDataRoot = process.env.DESIGN_AGENT_DATA_ROOT
  dataRoot = await mkdtemp(join(tmpdir(), 'design-agent-sessions-'))
  process.env.DESIGN_AGENT_DATA_ROOT = dataRoot
})

afterEach(async () => {
  if (previousDataRoot === undefined) delete process.env.DESIGN_AGENT_DATA_ROOT
  else process.env.DESIGN_AGENT_DATA_ROOT = previousDataRoot
  await rm(dataRoot, { recursive: true, force: true })
})

describe('SessionService', () => {
  it('removes a new workspace when persistence rejects session creation', async () => {
    let createdId = ''
    const service = new SessionService({
      createSession: (input) => {
        createdId = input.id
        throw new Error('database unavailable')
      },
      deleteSession: vi.fn(),
    })

    await expect(service.create('Test')).rejects.toThrow('database unavailable')
    expect(existsSync(sessionDir(createdId))).toBe(false)
  })

  it('moves the workspace out of service before deleting the durable session', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000001'
    mkdirSync(join(sessionDir(sessionId), 'workspace'), { recursive: true })
    const deleteSession = vi.fn(() => true)
    const service = new SessionService({
      createSession: vi.fn(),
      deleteSession,
    })

    await expect(service.delete(sessionId)).resolves.toBe(true)

    expect(deleteSession).toHaveBeenCalledWith(sessionId)
    expect(existsSync(sessionDir(sessionId))).toBe(false)
    expect(readdirSync(join(dataRoot, 'sessions'))).toEqual([])
  })

  it('restores the workspace when deleting the durable session fails', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000002'
    mkdirSync(join(sessionDir(sessionId), 'workspace'), { recursive: true })
    const service = new SessionService({
      createSession: vi.fn(),
      deleteSession: () => { throw new Error('database unavailable') },
    })

    await expect(service.delete(sessionId)).rejects.toThrow('database unavailable')
    expect(existsSync(join(sessionDir(sessionId), 'workspace'))).toBe(true)
  })
})
