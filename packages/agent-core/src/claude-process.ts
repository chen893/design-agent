import { spawn, type ChildProcess } from 'node:child_process'
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk'

const MAX_STDERR_BYTES = 64 * 1024
const URL_QUERY_PATTERN = /(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]*/gi
const SECRET_ASSIGNMENT_PATTERN = /((?:"?(?:authorization|x-api-key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|password)"?\s*[:=]\s*)"?)(?:Bearer\s+)?[^"',\s}\\]+/gi
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+\/=:-]+/gi
const KNOWN_CREDENTIAL_PATTERN = /\b(?:sk-ant|sk-lf|pk-lf)-[A-Za-z0-9_-]+\b/g

export interface DiagnosticRedaction {
  value: string
  replacement: string
}

export interface ClaudeExitDiagnostic {
  code: number | null
  signal: NodeJS.Signals | null
  spawnError?: string
  stderr: string
}

/**
 * Captures the SDK-owned CLI process so a run can prove it has exited before
 * releasing the session for another mutating turn.
 */
export class ClaudeProcessTracker {
  private child: ChildProcess | null = null
  private exited: Promise<void> = Promise.resolve()
  private terminating = false
  private spawnObserved = false
  private stderr = ''
  private exitDiagnostic: ClaudeExitDiagnostic | null = null
  private readonly onStderr?: (data: string) => void
  private readonly diagnosticRedactions: readonly DiagnosticRedaction[]
  private resolveSpawnObserved!: () => void
  private readonly spawnObservedPromise = new Promise<void>((resolve) => {
    this.resolveSpawnObserved = resolve
  })

  constructor(
    onStderr?: (data: string) => void,
    diagnosticRedactions: readonly DiagnosticRedaction[] = [],
  ) {
    this.onStderr = onStderr
    this.diagnosticRedactions = diagnosticRedactions
  }

  readonly spawnClaudeCodeProcess = (options: SpawnOptions): SpawnedProcess => {
    this.spawnObserved = true
    this.resolveSpawnObserved()
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      signal: options.signal,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    this.child = child
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const data = redactClaudeDiagnostic(String(chunk), this.diagnosticRedactions)
      const remaining = MAX_STDERR_BYTES - Buffer.byteLength(this.stderr)
      if (remaining <= 0) return
      const accepted = Buffer.from(data).subarray(0, remaining).toString()
      this.stderr += accepted
      if (accepted) this.onStderr?.(accepted)
    })
    this.exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => {
        this.exitDiagnostic = { code, signal, stderr: this.stderr }
        resolve()
      })
      // An AbortError can be emitted before the actual child exit. Only a
      // process that never received a pid is a failed spawn with no exit to await.
      child.once('error', (error) => {
        this.exitDiagnostic = {
          code: child.exitCode,
          signal: child.signalCode,
          spawnError: redactClaudeDiagnostic(error.message, this.diagnosticRedactions),
          stderr: this.stderr,
        }
        if (child.pid === undefined) resolve()
      })
    })
    if (this.terminating && child.exitCode === null) child.kill('SIGKILL')
    return child
  }

  /** Force-stop the captured process and wait until it has actually exited. */
  async terminate(timeoutMs: number): Promise<void> {
    this.terminating = true
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.forceTerminate(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error(`Claude CLI did not exit within ${timeoutMs}ms after SIGKILL`)),
            timeoutMs,
          )
        }),
      ])
    } finally {
      if (timeout) clearTimeout(timeout)
    }
  }

  private async forceTerminate(): Promise<void> {
    await this.spawnObservedPromise
    const child = this.child
    if (!child) return
    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL')
      } catch (error) {
        console.warn(`[agent] failed to force-kill Claude CLI: ${(error as Error).message}`)
      }
    }
    await this.exited
  }

  async waitForExit(): Promise<void> {
    await this.spawnObservedPromise
    await this.exited
  }

  getExitDiagnostic(): ClaudeExitDiagnostic | null {
    return this.exitDiagnostic
  }

  /** Called when query consumption ended before the SDK invoked the spawn hook. */
  markRunSettled(): void {
    if (!this.spawnObserved) this.resolveSpawnObserved()
  }
}

export function redactClaudeDiagnostic(
  value: string,
  replacements: readonly DiagnosticRedaction[] = [],
): string {
  let redacted = value
  for (const replacement of [...replacements]
    .filter((entry) => entry.value.length > 0)
    .sort((left, right) => right.value.length - left.value.length)) {
    redacted = redacted.split(replacement.value).join(replacement.replacement)
  }
  return redacted
    .replace(URL_QUERY_PATTERN, '$1?[REDACTED]')
    .replace(SECRET_ASSIGNMENT_PATTERN, '$1[REDACTED]')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(KNOWN_CREDENTIAL_PATTERN, '[REDACTED]')
}
