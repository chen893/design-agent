import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import {
  acquireRuntimeOwnerLock,
  releaseRuntimeOwnerLock,
  RUNTIME_OWNER_LOCK_FILENAME,
  RuntimeOwnerLockError,
} from '../src/runtime-owner-lock'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'design-agent-owner-lock-'))
  roots.push(root)
  return root
}

describe('RuntimeOwnerLock', () => {
  it('rejects a second owner while the first process is alive', async () => {
    const root = await createRoot()
    const first = acquireRuntimeOwnerLock(root)

    expect(() => acquireRuntimeOwnerLock(root)).toThrowError(
      expect.objectContaining<Partial<RuntimeOwnerLockError>>({ code: 'OWNER_ACTIVE' }),
    )

    first.release()
  })

  it('reclaims a stale lock only after its process is confirmed absent', async () => {
    const root = await createRoot()
    const path = join(root, RUNTIME_OWNER_LOCK_FILENAME)
    writeFileSync(path, `${JSON.stringify({
      version: 1,
      token: 'stale-token',
      pid: 42000,
      hostname: 'test-host',
      acquiredAt: '2026-08-02T00:00:00.000Z',
    })}\n`)

    const owner = acquireRuntimeOwnerLock(root, {
      createToken: () => 'new-token',
      hostname: () => 'test-host',
      inspectProcess: () => 'absent',
      pid: 42001,
    })

    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      token: 'new-token',
      pid: 42001,
    })
    owner.release()
  })

  it('refuses to reclaim a lock whose process state is unknown', async () => {
    const root = await createRoot()
    const path = join(root, RUNTIME_OWNER_LOCK_FILENAME)
    mkdirSync(root, { recursive: true })
    writeFileSync(path, `${JSON.stringify({
      version: 1,
      token: 'unknown-token',
      pid: 42000,
      hostname: 'test-host',
      acquiredAt: '2026-08-02T00:00:00.000Z',
    })}\n`)

    expect(() => acquireRuntimeOwnerLock(root, {
      hostname: () => 'test-host',
      inspectProcess: () => 'unknown',
    })).toThrowError(
      expect.objectContaining<Partial<RuntimeOwnerLockError>>({ code: 'OWNER_UNKNOWN' }),
    )
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ token: 'unknown-token' })
  })

  it('does not let a non-owner release the lock', async () => {
    const root = await createRoot()
    const owner = acquireRuntimeOwnerLock(root)

    expect(() => releaseRuntimeOwnerLock(owner.path, 'different-token')).toThrowError(
      expect.objectContaining<Partial<RuntimeOwnerLockError>>({ code: 'NOT_OWNER' }),
    )
    expect(readFileSync(owner.path, 'utf8')).toContain(owner.token)

    owner.release()
  })

  it('makes release idempotent for the owning lease', async () => {
    const root = await createRoot()
    const owner = acquireRuntimeOwnerLock(root)

    expect(owner.release()).toBe(true)
    expect(owner.release()).toBe(false)
  })
})
