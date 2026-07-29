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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

describe('paths', () => {
  it('resolves active and archived skill roots without loading legacy skills', async () => {
    const { REPO_ROOT, SKILLS_DIR } = await import('../src/paths.js')
    expect(SKILLS_DIR).toBe(join(REPO_ROOT, 'skills'))
    expect(existsSync(join(SKILLS_DIR, 'claude-design', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(SKILLS_DIR, 'vercel-design', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(SKILLS_DIR, '_archive', 'solo-prototype@0.6', 'SKILL.md'))).toBe(true)
  })
})

describe('session-store', () => {
  let dataRoot: string
  let prev: string | undefined

  beforeEach(() => {
    dataRoot = mkdtempSync(join(tmpdir(), 'design-agent-test-'))
    prev = process.env.DESIGN_AGENT_DATA_ROOT
    process.env.DESIGN_AGENT_DATA_ROOT = dataRoot
  })

  afterEach(() => {
    if (prev === undefined) delete process.env.DESIGN_AGENT_DATA_ROOT
    else process.env.DESIGN_AGENT_DATA_ROOT = prev
    rmSync(dataRoot, { recursive: true, force: true })
  })

  it('persists session meta and workspace; messages come from Claude transcript', async () => {
    const store = await import('../src/session-store/index.js')
    const session = await store.createSession('测试会话')
    expect(session.title).toBe('测试会话')
    expect(existsSync(session.workspacePath)).toBe(true)
    expect(existsSync(join(dataRoot, 'sessions', session.id, 'meta.json'))).toBe(true)
    expect(existsSync(join(dataRoot, 'sessions', session.id, 'messages.jsonl'))).toBe(false)

    // No claudeSessionId → empty transcript
    const messages = await store.getMessages(session.id)
    expect(messages).toHaveLength(0)

    const withClaude = await store.updateSession(session.id, { claudeSessionId: 'fake-claude-id' })
    expect(withClaude?.claudeSessionId).toBe('fake-claude-id')

    const listed = await store.listSessions()
    expect(listed.some((s) => s.id === session.id)).toBe(true)

    await store.deleteSession(session.id)
    expect(await store.getSession(session.id)).toBeUndefined()
  })

  it('serializes concurrent patches without losing unrelated fields', async () => {
    const store = await import('../src/session-store/index.js')
    const session = await store.createSession('并发写入')

    const writes = await Promise.allSettled([
      store.updateSession(session.id, { claudeSessionId: 'claude-1' }),
      store.updateSession(session.id, { designLibrary: 'library-1' }),
      store.updateSession(session.id, { designSkillId: 'skill-1' }),
    ])

    expect(writes.every(result => result.status === 'fulfilled')).toBe(true)
    expect(await store.getSession(session.id)).toMatchObject({
      claudeSessionId: 'claude-1',
      designLibrary: 'library-1',
      designSkillId: 'skill-1',
    })
  })
})

describe('workspace-scanner helpers', () => {
  it('extractHtmlTitle reads <title>', async () => {
    const { extractHtmlTitle } = await import('../src/workspace-scanner.js')
    expect(extractHtmlTitle('<html><head><title>Hello</title></head></html>', 'fallback')).toBe('Hello')
    expect(extractHtmlTitle('<html></html>', 'fallback')).toBe('fallback')
  })
})

describe('agent-dispatch-map', () => {
  let dataRoot: string

  beforeEach(() => {
    dataRoot = mkdtempSync(join(tmpdir(), 'agent-dispatch-'))
  })

  afterEach(() => {
    rmSync(dataRoot, { recursive: true, force: true })
  })

  it('extracts agentId from JSON and mixed text', async () => {
    const { extractAgentIdFromToolResult } = await import('../src/agent-dispatch-map.js')
    expect(extractAgentIdFromToolResult('{"status":"completed","agentId":"abc-123-def"}')).toBe('abc-123-def')
    expect(extractAgentIdFromToolResult({ agent_id: 'uuid-here-ok' })).toBe('uuid-here-ok')
    expect(extractAgentIdFromToolResult('Agent launched\nagentId: deadbeef-cafe-babe')).toBe('deadbeef-cafe-babe')
    expect(extractAgentIdFromToolResult('no id here')).toBeUndefined()
  })

  it('persists agentId and exposes latest for resume', async () => {
    const {
      recordAgentDispatchStart,
      recordAgentDispatchId,
      latestResumeAgentId,
      loadAgentDispatchMap,
      AGENT_DISPATCH_MAP_FILENAME,
    } = await import('../src/agent-dispatch-map.js')

    recordAgentDispatchStart(dataRoot, 'tool-1', {
      description: 'Generate cart page',
      subagentType: 'page-generator',
    })
    recordAgentDispatchId(dataRoot, 'agent-aaa-111', {
      toolUseId: 'tool-1',
      description: 'Generate cart page',
      subagentType: 'page-generator',
    })

    expect(latestResumeAgentId(dataRoot)).toBe('agent-aaa-111')
    const map = loadAgentDispatchMap(dataRoot)
    expect(map.byToolUseId['tool-1']?.agentId).toBe('agent-aaa-111')
    expect(existsSync(join(dataRoot, AGENT_DISPATCH_MAP_FILENAME))).toBe(true)
  })
})

describe('empty main gate + resume hint', () => {
  let dataRoot: string

  beforeEach(() => {
    dataRoot = mkdtempSync(join(tmpdir(), 'empty-main-'))
  })

  afterEach(() => {
    rmSync(dataRoot, { recursive: true, force: true })
  })

  it('emitHtmlWriteCanvasEvents marks needsResume with latest agentId', async () => {
    const { recordAgentDispatchId } = await import('../src/agent-dispatch-map.js')
    const { emitHtmlWriteCanvasEvents } = await import('../src/workspace-scanner.js')
    const { isHtmlContentReady } = await import('@design-agent/shared')

    const skeleton = '<!DOCTYPE html><html><head><title>X</title></head><body><main></main></body></html>'
    expect(isHtmlContentReady(skeleton)).toBe(false)

    recordAgentDispatchId(dataRoot, 'resume-me-999', { toolUseId: 't1' })

    const events: Array<{ type: string; data: Record<string, unknown> }> = []
    const status = emitHtmlWriteCanvasEvents(
      'pages/index.html',
      skeleton,
      (e) => events.push(e as { type: string; data: Record<string, unknown> }),
      'desktop',
      dataRoot,
    )

    expect(status).toBe('generating')
    expect(events[0]?.type).toBe('canvas.page_generating')
    expect(events[0]?.data.pageId).toBe('page-index')
    expect(events[0]?.data.needsResume).toBe(true)
    expect(events[0]?.data.resumeAgentId).toBe('resume-me-999')
  })

  it('canvasPageIdFromHtmlPath aligns with .design page-{slug}', async () => {
    const { canvasPageIdFromHtmlPath } = await import('../src/workspace-scanner.js')
    expect(canvasPageIdFromHtmlPath('pages/index.html')).toBe('page-index')
    expect(canvasPageIdFromHtmlPath('pages/page-home.html')).toBe('page-home')
  })
})

describe('bash-script-policy', () => {
  it('allows non-node bash and current design Skill scripts', async () => {
    const { evaluateBashPermission, ALLOWED_SKILL_SCRIPTS } = await import('../src/bash-script-policy.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const scriptDir = resolveDesignSkill('claude-design').scriptDir!

    expect(evaluateBashPermission('mkdir -p pages').allow).toBe(true)
    expect(evaluateBashPermission(`node ${scriptDir}/apply-theme-head.mjs a.css b.html --replace-head`, undefined, [scriptDir]).allow).toBe(true)
    expect(evaluateBashPermission(`node ${scriptDir}/scan-minimal.mjs /tmp/proj --expected-pages=4`, undefined, [scriptDir]).allow).toBe(true)
    expect(ALLOWED_SKILL_SCRIPTS).toContain('apply-theme-head.mjs')
    expect(ALLOWED_SKILL_SCRIPTS).toContain('scan-minimal.mjs')
  })

  it('denies inline node, archived scripts, and non-allowlisted scripts', async () => {
    const { evaluateBashPermission } = await import('../src/bash-script-policy.js')
    const { REPO_ROOT } = await import('../src/paths.js')

    const inline = evaluateBashPermission(`node -e "console.log(1)"`)
    expect(inline.allow).toBe(false)
    if (!inline.allow) expect(inline.reason).toMatch(/inline node/)

    const archivedScript = join(REPO_ROOT, 'skills', '_archive', 'solo-design', 'script', 'fill-html-head.mjs')
    const legacy = evaluateBashPermission(`node ${archivedScript} a.css b.html`)
    expect(legacy.allow).toBe(false)

    const other = evaluateBashPermission('node /tmp/evil.mjs')
    expect(other.allow).toBe(false)
    if (!other.allow) expect(other.reason).toMatch(/not in allowlist|outside skill script dirs/)
  })

  it('denies node preload and loader flags before an allowlisted script', async () => {
    const { evaluateBashPermission } = await import('../src/bash-script-policy.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const scriptDir = resolveDesignSkill('claude-design').scriptDir!
    const script = `${scriptDir}/scan-minimal.mjs`

    for (const command of [
      `node --require /tmp/evil.js ${script}`,
      `node -r /tmp/evil.js ${script}`,
      `node --import=/tmp/evil.js ${script}`,
      `node --loader /tmp/evil.mjs ${script}`,
    ]) {
      const result = evaluateBashPermission(command)
      expect(result.allow, command).toBe(false)
      if (!result.allow) expect(result.reason).toMatch(/preload|loader|import/)
    }
  })
})

describe('workspace path safety', () => {
  it('accepts workspace aliases and rejects traversal, prefix collisions, and symlinks', async () => {
    const { resolveWorkspacePath } = await import('../src/path-safety.js')
    const root = mkdtempSync(join(tmpdir(), 'path-safety-'))
    const workspace = join(root, 'workspace')
    const outside = join(root, 'workspace-evil')
    mkdirSync(workspace)
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(join(outside, 'secret.txt'), join(workspace, 'file-link'))
    symlinkSync(outside, join(workspace, 'dir-link'))

    try {
      expect(resolveWorkspacePath(workspace, '/workspace/pages/new.html')).toMatchObject({
        ok: true,
        path: join(workspace, 'pages', 'new.html'),
      })
      expect(resolveWorkspacePath(workspace, '../workspace-evil/secret.txt').ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(outside, 'secret.txt')).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'file-link'), { mustExist: true }).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'dir-link', 'new.txt')).ok).toBe(false)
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

describe('projectSessionMessages', () => {
  it('projects user text and assistant tool parts; folds tool_result', async () => {
    const { projectSessionMessages } = await import('../src/transcript.js')
    const msgs = projectSessionMessages('s1', [
      {
        type: 'user',
        uuid: 'u1',
        session_id: 'c1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { role: 'user', content: '你好' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        session_id: 'c1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '思考一下' },
            { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.md' } },
            { type: 'text', text: '完成了' },
          ],
        },
      },
      {
        type: 'user',
        uuid: 'u2',
        session_id: 'c1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tu1', content: 'file body', is_error: false },
          ],
        },
      },
    ] as any)

    expect(msgs).toHaveLength(2)
    expect(msgs[0]).toMatchObject({ role: 'user', text: '你好' })
    expect(msgs[1]?.role).toBe('assistant')
    if (msgs[1]?.role !== 'assistant') throw new Error('expected assistant')
    expect(msgs[1].parts.some((p) => p.type === 'reasoning')).toBe(true)
    expect(msgs[1].parts.some((p) => p.type === 'text' && p.text === '完成了')).toBe(true)
    const tool = msgs[1].parts.find((p) => p.type === 'tool')
    expect(tool?.type).toBe('tool')
    if (tool?.type === 'tool') {
      expect(tool.state.status).toBe('completed')
      expect(tool.state.input).toEqual({ file_path: 'a.md' })
    }
  })
})

describe('foldSubagentMessages', () => {
  it('attaches subagent parts under parent Agent toolUseId; skips subagent user prompts', async () => {
    const { projectSessionMessages, foldSubagentMessages } = await import('../src/transcript.js')
    const main = projectSessionMessages('s1', [
      {
        type: 'user',
        uuid: 'u1',
        session_id: 'c1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { role: 'user', content: '做一页' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        session_id: 'c1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'call_agent_1',
              name: 'Agent',
              input: { description: '生成页面', subagent_type: 'page-generator' },
            },
          ],
        },
      },
    ] as any)

    const folded = foldSubagentMessages(main, [
      {
        type: 'user',
        uuid: 'su1',
        session_id: 'c1',
        parent_tool_use_id: 'call_agent_1',
        parent_agent_id: null,
        message: { role: 'user', content: 'Task: Generate HTML page — huge prompt' },
      },
      {
        type: 'assistant',
        uuid: 'sa1',
        session_id: 'c1',
        parent_tool_use_id: 'call_agent_1',
        parent_agent_id: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '子 agent 思考' },
            { type: 'tool_use', id: 'tu_write', name: 'Write', input: { file_path: 'a.html', content: '<main/>' } },
          ],
        },
      },
      {
        type: 'user',
        uuid: 'su2',
        session_id: 'c1',
        parent_tool_use_id: 'call_agent_1',
        parent_agent_id: null,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_write', content: 'ok', is_error: false }],
        },
      },
    ] as any)

    // Still only main user + assistant — subagent prompt not promoted
    expect(folded).toHaveLength(2)
    expect(folded.every((m) => !(m.role === 'user' && m.text.includes('huge prompt')))).toBe(true)

    const assistant = folded[1]
    expect(assistant?.role).toBe('assistant')
    if (assistant?.role !== 'assistant') throw new Error('expected assistant')

    const nested = assistant.parts.filter((p) => p.parentToolUseId === 'call_agent_1')
    expect(nested.length).toBeGreaterThanOrEqual(2)
    expect(nested.some((p) => p.type === 'reasoning')).toBe(true)
    const write = nested.find((p) => p.type === 'tool' && p.name === 'Write')
    expect(write?.type).toBe('tool')
    if (write?.type === 'tool') {
      expect(write.state.status).toBe('completed')
    }
  })
})
