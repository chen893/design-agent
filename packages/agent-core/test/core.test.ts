import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('paths', () => {
  it('resolves the active Skill root without retaining legacy snapshots', async () => {
    const { REPO_ROOT, SKILLS_DIR } = await import('../src/paths.js')
    expect(SKILLS_DIR).toBe(join(REPO_ROOT, 'skills'))
    expect(existsSync(join(SKILLS_DIR, 'claude-design', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(SKILLS_DIR, 'vercel-design', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(SKILLS_DIR, '_archive'))).toBe(false)
  })
})

describe('workspace-scanner helpers', () => {
  it('extractHtmlTitle reads <title>', async () => {
    const { extractHtmlTitle } = await import('../src/workspace-scanner.js')
    expect(extractHtmlTitle('<html><head><title>Hello</title></head></html>', 'fallback')).toBe('Hello')
    expect(extractHtmlTitle('<html></html>', 'fallback')).toBe('fallback')
  })
})

describe('tool error state', () => {
  it('drops diagnostic output when an SSE error annotates the tool', async () => {
    const { mergeToolErrorState } = await import('@design-agent/shared')
    expect(mergeToolErrorState(
      {
        status: 'error',
        input: { workspace_path: '/workspace' },
        code: 'TOOL_EXECUTION_FAILED',
        error: 'original error',
        attempt: 2,
      },
      {
        v: 1,
        code: 'TOOL_EXECUTION_FAILED',
        message: 'specific host contract error',
      },
    )).toEqual({
      status: 'error',
      input: { workspace_path: '/workspace' },
      code: 'TOOL_EXECUTION_FAILED',
      error: 'specific host contract error',
      attempt: 2,
    })
  })
})

describe('agent process and tool-error boundaries', () => {
  it('waits for the captured Claude CLI child to exit after force termination', async () => {
    const { ClaudeProcessTracker } = await import('../src/claude-process.js')
    const tracker = new ClaudeProcessTracker()
    const child = tracker.spawnClaudeCodeProcess({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1_000)'],
      cwd: process.cwd(),
      env: process.env,
      signal: new AbortController().signal,
    })
    let exited = false
    child.once('exit', () => { exited = true })
    expect(child.exitCode).toBeNull()
    await tracker.terminate(5_000)
    expect(child.killed).toBe(true)
    expect(exited).toBe(true)
  })

  it('does not prove termination before the SDK either spawns or settles', async () => {
    const { ClaudeProcessTracker } = await import('../src/claude-process.js')
    const tracker = new ClaudeProcessTracker()
    let settled = false
    const termination = tracker.terminate(1_000).then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    tracker.markRunSettled()
    await termination
    expect(settled).toBe(true)
  })

  it('captures bounded CLI stderr and the unexpected exit reason', async () => {
    const { ClaudeProcessTracker } = await import('../src/claude-process.js')
    const stderr: string[] = []
    const tracker = new ClaudeProcessTracker((data) => stderr.push(data))
    tracker.spawnClaudeCodeProcess({
      command: process.execPath,
      args: ['-e', "process.stderr.write('provider timeout\\n'); process.exit(7)"],
      cwd: process.cwd(),
      env: process.env,
      signal: new AbortController().signal,
    })

    await tracker.waitForExit()

    expect(stderr.join('')).toContain('provider timeout')
    expect(tracker.getExitDiagnostic()).toMatchObject({ code: 7, signal: null })
  })

  it('redacts credentials, URL queries, and private roots from CLI diagnostics', async () => {
    const { redactClaudeDiagnostic } = await import('../src/claude-process.js')
    const privateRoot = '/Users/test/private/session'
    const diagnostic = redactClaudeDiagnostic([
      'Authorization: Bearer provider-secret',
      'x-api-key=another-secret',
      'endpoint=https://collector.example/v1/traces?token=query-secret',
      `workspace=${privateRoot}/project/pages/home.html`,
      'credential=sk-lf-example',
    ].join('\n'), [{ value: privateRoot, replacement: '<workspace>' }])

    expect(diagnostic).toContain('Authorization: [REDACTED]')
    expect(diagnostic).toContain('x-api-key=[REDACTED]')
    expect(diagnostic).toContain('https://collector.example/v1/traces?[REDACTED]')
    expect(diagnostic).toContain('<workspace>/project/pages/home.html')
    expect(diagnostic).not.toContain('provider-secret')
    expect(diagnostic).not.toContain('another-secret')
    expect(diagnostic).not.toContain('query-secret')
    expect(diagnostic).not.toContain('sk-lf-example')
    expect(diagnostic).not.toContain(privateRoot)
  })

  it('observes a rejected stream without an unhandled finally promise', async () => {
    const { observeRunSettled } = await import('../src/agent.js')
    let calls = 0
    const rejected = Promise.reject(new Error('stream failure'))
    observeRunSettled(rejected, () => { calls += 1 })
    await Promise.resolve()
    expect(calls).toBe(1)
  })

  it('gracefully drains active MCP work before rejecting new mutations', async () => {
    const { McpOperationLatch } = await import('../src/mcp-operation-latch.js')
    const latch = new McpOperationLatch()
    let finish!: () => void
    const active = latch.run(() => new Promise<void>((resolve) => { finish = resolve }))
    const termination = latch.drain()
    expect(latch.signal.aborted).toBe(false)
    finish()
    await Promise.all([active, termination])
    await expect(latch.run(() => undefined)).rejects.toThrow(/terminating/)
  })

  it('force termination aborts active mutating MCP work', async () => {
    const { McpOperationLatch } = await import('../src/mcp-operation-latch.js')
    const latch = new McpOperationLatch()
    const active = latch.run(async () => {
      await new Promise((resolve) => latch.signal.addEventListener('abort', resolve, { once: true }))
    })
    const termination = latch.terminate(1_000)
    expect(latch.signal.aborted).toBe(true)
    await Promise.all([active, termination])
  })

  it('bounds force termination when an MCP handler ignores abort', async () => {
    vi.useFakeTimers()
    try {
      const { McpOperationLatch } = await import('../src/mcp-operation-latch.js')
      const latch = new McpOperationLatch()
      void latch.run(() => new Promise<void>(() => {}))

      const termination = latch.terminate(50)
      const rejection = expect(termination).rejects.toThrow(
        'Mutating MCP operations did not finish within 50ms after abort',
      )
      await vi.advanceTimersByTimeAsync(50)
      await rejection
    } finally {
      vi.useRealTimers()
    }
  })

  it('removes internal runtime correction and raw output from failed tool parts', async () => {
    const { applyToolResultToPart, sanitizePublicToolError } = await import('../src/part-builders.js')
    const correction = '<runtime-correction>internal retry guidance</runtime-correction>'
    expect(sanitizePublicToolError(`read failed\n${correction}`)).toBe('read failed')
    const part = applyToolResultToPart({
      id: 'part',
      type: 'tool',
      toolUseId: 'tool',
      name: 'Read',
      parentToolUseId: null,
      state: { status: 'pending', input: { file_path: '/tmp/a' } },
    }, {
      content: `not found\n${correction}`,
    }, true)
    expect(part.state).toEqual({
      status: 'error',
      input: { file_path: '/tmp/a' },
      error: 'not found',
    })
  })
})

describe('canvas page identity', () => {
  it('canvasPageIdFromHtmlPath aligns with .design page-{slug}', async () => {
    const { canvasPageIdFromHtmlPath } = await import('../src/workspace-scanner.js')
    expect(canvasPageIdFromHtmlPath('pages/index.html')).toBe('page-index')
    expect(canvasPageIdFromHtmlPath('pages/page-home.html')).toBe('page-home')
  })
})

describe('workspace path safety', () => {
  it('accepts workspace aliases and rejects traversal, prefix collisions, and symlinks', async () => {
    const {
      relativePathWithinRoot,
      resolveReadablePath,
      resolveWorkspacePath,
      resolveWorkspaceWritePath,
    } = await import('../src/path-safety.js')
    const root = mkdtempSync(join(tmpdir(), 'path-safety-'))
    const workspace = join(root, 'workspace')
    const outside = join(root, 'workspace-evil')
    mkdirSync(workspace)
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(join(outside, 'secret.txt'), join(workspace, 'file-link'))
    symlinkSync(outside, join(workspace, 'dir-link'))
    mkdirSync(join(workspace, 'nested'))

    try {
      expect(resolveWorkspacePath(workspace, '/workspace/pages/new.html')).toMatchObject({
        ok: true,
        path: join(workspace, 'pages', 'new.html'),
      })
      expect(resolveWorkspacePath(workspace, '../workspace-evil/secret.txt').ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(outside, 'secret.txt')).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'file-link'), { mustExist: true }).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'dir-link', 'new.txt')).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'nested', 'new.json')).ok).toBe(true)
      expect(resolveWorkspaceWritePath(workspace, '/workspace/project.design').ok).toBe(false)
      expect(resolveWorkspaceWritePath(workspace, '/workspace/app/assets/brand.css', {
        hostOwnedProjectAssetPaths: ['assets/brand.css'],
      }).ok).toBe(false)
      expect(resolveWorkspaceWritePath(workspace, '/workspace/app/pages/index.html', {
        allowedExtensions: new Set(['.jpg', '.jpeg', '.png']),
      }).ok).toBe(false)
      expect(resolveWorkspaceWritePath(workspace, '/workspace/app/assets/hero.jpg', {
        allowedExtensions: new Set(['.jpg', '.jpeg', '.png']),
      }).ok).toBe(true)

      const workspaceAlias = join(root, 'workspace-alias')
      const canonicalPage = join(workspace, 'nested', 'page.html')
      writeFileSync(canonicalPage, '<main />')
      symlinkSync(workspace, workspaceAlias, 'dir')
      expect(resolveReadablePath(
        workspaceAlias,
        canonicalPage,
        [workspaceAlias],
        { mustExist: true },
      )).toEqual({ ok: true, path: canonicalPage })
      expect(resolveWorkspacePath(workspaceAlias, canonicalPage, { mustExist: true }))
        .toEqual({ ok: true, path: canonicalPage })
      expect(resolveWorkspaceWritePath(workspaceAlias, canonicalPage, {
        allowedRoots: [join(workspaceAlias, 'nested')],
        mustExist: true,
      })).toEqual({ ok: true, path: canonicalPage })
      expect(relativePathWithinRoot(workspaceAlias, canonicalPage)).toBe(join('nested', 'page.html'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('minimax-image credentials', () => {
  it('derives API host from Anthropic-compatible base URL', async () => {
    const { hostFromAnthropicBaseUrl } = await import('../src/minimax-image.js')
    expect(hostFromAnthropicBaseUrl('https://api.minimax.io/anthropic')).toBe('https://api.minimax.io')
    expect(hostFromAnthropicBaseUrl('https://api.minimaxi.com/anthropic/')).toBe('https://api.minimaxi.com')
  })
})

describe('image-provider', () => {
  it('defaults to placeholder without MINIMAX_API_KEY', async () => {
    const { resolveImageProviderId, generateDesignImage, MIN_ASSET_BYTES } = await import('../src/image-provider.js')
    const env = { ...process.env }
    delete env.MINIMAX_API_KEY
    delete env.IMAGE_PROVIDER
    expect(resolveImageProviderId(env)).toBe('placeholder')

    const dir = mkdtempSync(join(tmpdir(), 'img-ph-'))
    const jpgOut = join(dir, 'hero-main.jpg')
    const pngOut = join(dir, 'hero-main.png')
    try {
      const jpg = await generateDesignImage({ prompt: 'test', outputPath: jpgOut }, env)
      expect(jpg.provider).toBe('placeholder')
      expect(jpg.status).toBe('placeholder')
      const jpgBuf = readFileSync(jpgOut)
      expect(jpgBuf.length).toBeGreaterThanOrEqual(MIN_ASSET_BYTES)
      expect(jpgBuf[0]).toBe(0xff)
      expect(jpgBuf[1]).toBe(0xd8)

      const png = await generateDesignImage({ prompt: 'test', outputPath: pngOut }, env)
      const pngBuf = readFileSync(pngOut)
      expect(pngBuf.length).toBeGreaterThanOrEqual(MIN_ASSET_BYTES)
      expect(pngBuf.slice(0, 4).toString('hex')).toBe('89504e47')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('selects minimax when key is present and provider auto', async () => {
    const { resolveImageProviderId } = await import('../src/image-provider.js')
    expect(resolveImageProviderId({ MINIMAX_API_KEY: 'sk-test' })).toBe('minimax')
    expect(resolveImageProviderId({ IMAGE_PROVIDER: 'placeholder', MINIMAX_API_KEY: 'sk-test' })).toBe('placeholder')
  })
})
