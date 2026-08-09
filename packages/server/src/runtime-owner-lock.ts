import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname as getHostname } from 'node:os'
import { join } from 'node:path'

export const RUNTIME_OWNER_LOCK_FILENAME = 'runtime-owner.lock'

interface RuntimeOwnerRecord {
  version: 1
  token: string
  pid: number
  hostname: string
  acquiredAt: string
}

interface LockSnapshot {
  record: RuntimeOwnerRecord
  device: number
  inode: number
}

export type RuntimeOwnerProcessStatus = 'alive' | 'absent' | 'unknown'

export interface RuntimeOwnerLockDependencies {
  createToken?: () => string
  hostname?: () => string
  inspectProcess?: (pid: number) => RuntimeOwnerProcessStatus
  now?: () => Date
  pid?: number
}

export type RuntimeOwnerLockErrorCode =
  | 'OWNER_ACTIVE'
  | 'OWNER_UNKNOWN'
  | 'NOT_OWNER'

export class RuntimeOwnerLockError extends Error {
  constructor(
    readonly code: RuntimeOwnerLockErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RuntimeOwnerLockError'
  }
}

export class RuntimeOwnerLock {
  private released = false

  constructor(
    readonly path: string,
    readonly token: string,
    readonly pid: number,
  ) {}

  release(): boolean {
    if (this.released) return false
    const removed = releaseRuntimeOwnerLock(this.path, this.token)
    this.released = true
    return removed
  }
}

export function acquireRuntimeOwnerLock(
  dataRoot: string,
  dependencies: RuntimeOwnerLockDependencies = {},
): RuntimeOwnerLock {
  mkdirSync(dataRoot, { recursive: true })
  const path = join(dataRoot, RUNTIME_OWNER_LOCK_FILENAME)
  const record: RuntimeOwnerRecord = {
    version: 1,
    token: dependencies.createToken?.() ?? randomUUID(),
    pid: dependencies.pid ?? process.pid,
    hostname: dependencies.hostname?.() ?? getHostname(),
    acquiredAt: (dependencies.now?.() ?? new Date()).toISOString(),
  }
  assertOwnerRecord(record)

  if (tryCreateLock(path, record)) {
    return new RuntimeOwnerLock(path, record.token, record.pid)
  }

  const existing = readLockSnapshot(path)
  const localHostname = dependencies.hostname?.() ?? getHostname()
  const processStatus = existing.record.hostname === localHostname
    ? (dependencies.inspectProcess ?? inspectLocalProcess)(existing.record.pid)
    : 'unknown'

  if (processStatus === 'alive') {
    throw new RuntimeOwnerLockError(
      'OWNER_ACTIVE',
      `Runtime data root is already owned by process ${existing.record.pid} on ${existing.record.hostname}: ${path}`,
    )
  }
  if (processStatus !== 'absent') {
    throw new RuntimeOwnerLockError(
      'OWNER_UNKNOWN',
      `Runtime owner at ${path} cannot be proven absent; refusing to replace its lock`,
    )
  }

  removeStaleLock(path, existing)
  if (!tryCreateLock(path, record)) {
    const current = readLockSnapshot(path)
    throw new RuntimeOwnerLockError(
      'OWNER_ACTIVE',
      `Runtime data root ownership changed to process ${current.record.pid} on ${current.record.hostname}: ${path}`,
    )
  }
  return new RuntimeOwnerLock(path, record.token, record.pid)
}

export function releaseRuntimeOwnerLock(path: string, token: string): boolean {
  if (!existsSync(path)) return false
  const snapshot = readLockSnapshot(path)
  if (snapshot.record.token !== token) {
    throw new RuntimeOwnerLockError(
      'NOT_OWNER',
      `Runtime owner lock at ${path} belongs to a different owner`,
    )
  }
  assertSnapshotUnchanged(path, snapshot)
  unlinkSync(path)
  return true
}

function tryCreateLock(path: string, record: RuntimeOwnerRecord): boolean {
  let descriptor: number
  try {
    descriptor = openSync(
      path,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600,
    )
  } catch (error) {
    if (isNodeError(error, 'EEXIST')) return false
    throw error
  }

  let writeError: unknown
  try {
    writeFileSync(descriptor, `${JSON.stringify(record)}\n`, 'utf8')
    fsyncSync(descriptor)
  } catch (error) {
    writeError = error
  } finally {
    closeSync(descriptor)
  }
  if (writeError) {
    try {
      unlinkSync(path)
    } catch {
      // Preserve the original creation error.
    }
    throw writeError
  }
  return true
}

function readLockSnapshot(path: string): LockSnapshot {
  let raw: string
  let stats: ReturnType<typeof lstatSync>
  try {
    stats = lstatSync(path)
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    throw new RuntimeOwnerLockError(
      'OWNER_UNKNOWN',
      `Runtime owner lock at ${path} cannot be inspected: ${errorMessage(error)}`,
    )
  }

  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new RuntimeOwnerLockError(
      'OWNER_UNKNOWN',
      `Runtime owner lock at ${path} is not a regular file`,
    )
  }

  let candidate: unknown
  try {
    candidate = JSON.parse(raw)
    assertOwnerRecord(candidate)
  } catch (error) {
    throw new RuntimeOwnerLockError(
      'OWNER_UNKNOWN',
      `Runtime owner lock at ${path} is invalid: ${errorMessage(error)}`,
    )
  }

  return {
    record: candidate,
    device: stats.dev,
    inode: stats.ino,
  }
}

function removeStaleLock(path: string, expected: LockSnapshot): void {
  const current = readLockSnapshot(path)
  if (
    current.device !== expected.device
    || current.inode !== expected.inode
    || current.record.token !== expected.record.token
  ) {
    throw new RuntimeOwnerLockError(
      'OWNER_ACTIVE',
      `Runtime data root ownership changed while checking stale lock: ${path}`,
    )
  }
  unlinkSync(path)
}

function assertSnapshotUnchanged(path: string, expected: LockSnapshot): void {
  const current = readLockSnapshot(path)
  if (
    current.device !== expected.device
    || current.inode !== expected.inode
    || current.record.token !== expected.record.token
  ) {
    throw new RuntimeOwnerLockError(
      'NOT_OWNER',
      `Runtime owner lock at ${path} changed before it could be released`,
    )
  }
}

function assertOwnerRecord(value: unknown): asserts value is RuntimeOwnerRecord {
  if (
    typeof value !== 'object'
    || value === null
    || !('version' in value)
    || value.version !== 1
    || !('token' in value)
    || typeof value.token !== 'string'
    || value.token.length === 0
    || !('pid' in value)
    || !Number.isSafeInteger(value.pid)
    || (value.pid as number) <= 0
    || !('hostname' in value)
    || typeof value.hostname !== 'string'
    || value.hostname.length === 0
    || !('acquiredAt' in value)
    || typeof value.acquiredAt !== 'string'
    || !Number.isFinite(Date.parse(value.acquiredAt))
  ) {
    throw new Error('expected version, token, pid, hostname, and acquiredAt')
  }
}

function inspectLocalProcess(pid: number): RuntimeOwnerProcessStatus {
  try {
    process.kill(pid, 0)
    return 'alive'
  } catch (error) {
    if (isNodeError(error, 'ESRCH')) return 'absent'
    return 'unknown'
  }
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === code
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
