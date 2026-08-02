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
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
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

describe('durable turn outcomes', () => {
  it('reattaches run results to transcript messages by id or completion time', async () => {
    const { applyTurnResults } = await import('../src/session-store/index.js')
    const messages = [
      { id: 'u1', sessionId: 's1', role: 'user' as const, text: 'one', createdAt: 10 },
      { id: 'transcript-a1', sessionId: 's1', role: 'assistant' as const, parts: [], createdAt: 20 },
      { id: 'u2', sessionId: 's1', role: 'user' as const, text: 'two', createdAt: 30 },
      { id: 'transcript-a2', sessionId: 's1', role: 'assistant' as const, parts: [], createdAt: 40 },
    ]

    expect(applyTurnResults(messages, [
      { messageId: 'live-a1', outcome: 'error', summary: 'failed', completedAt: 25 },
      { messageId: 'transcript-a2', outcome: 'ok', completedAt: 45 },
    ])).toMatchObject([
      {},
      { id: 'transcript-a1', outcome: 'error', summary: 'failed', completedAt: 25 },
      {},
      { id: 'transcript-a2', outcome: 'ok', completedAt: 45 },
    ])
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
  it('preserves diagnostic output when an SSE error annotates the tool', async () => {
    const { mergeToolErrorState } = await import('@design-agent/shared')
    const output = { error: 'host contract detail', fields: ['pages'] }
    expect(mergeToolErrorState(
      {
        status: 'error',
        input: { workspace_path: '/workspace' },
        error: 'original error',
        output,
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
      error: 'specific host contract error',
      output,
      attempt: 2,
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

describe('bash-script-policy', () => {
  it('allows workspace setup, authorized asset copies, and current design Skill scripts', async () => {
    const { evaluateBashPermission, ALLOWED_SKILL_SCRIPTS } = await import('../src/bash-script-policy.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const root = mkdtempSync(join(tmpdir(), 'bash-policy-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const scriptDir = resolveDesignSkill('claude-design').scriptDir!
    const skillDir = resolveDesignSkill('claude-design').dir

    try {
      writeFileSync(join(workspace, 'colors_and_type.css'), ':root {}')
      writeFileSync(join(workspace, 'page.html'), '<main>ok</main>')

      expect(evaluateBashPermission('mkdir -p pages assets', workspace, [scriptDir], [workspace, skillDir]).allow).toBe(true)
      expect(evaluateBashPermission(`ls -lah ${skillDir}`, workspace, [scriptDir], [workspace, skillDir]).allow).toBe(true)
      expect(evaluateBashPermission(`ls -la ${workspace}`, workspace, [scriptDir], [workspace, skillDir])).toMatchObject({
        allow: false,
        reason: expect.stringContaining('Host runtime state'),
      })
      expect(evaluateBashPermission(`ls ${workspace}`, workspace, [scriptDir], [workspace, skillDir]).allow).toBe(true)
      expect(evaluateBashPermission(
        `cp ${skillDir}/SOURCE.txt assets/SOURCE.txt`,
        workspace,
        [scriptDir],
        [workspace, skillDir],
      ).allow).toBe(true)
      expect(evaluateBashPermission(
        `node ${scriptDir}/apply-theme-head.mjs colors_and_type.css page.html --replace-head`,
        workspace,
        [scriptDir],
        [workspace, skillDir],
      ).allow).toBe(true)
      expect(ALLOWED_SKILL_SCRIPTS).toContain('apply-theme-head.mjs')
      expect(ALLOWED_SKILL_SCRIPTS).toContain('scan-minimal.mjs')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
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
    if (!other.allow) expect(other.reason).toMatch(/not in allowlist|outside skill script dirs|outside allowed read roots/)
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

  it('denies unknown options passed to official scripts', async () => {
    const { evaluateBashPermission } = await import('../src/bash-script-policy.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const root = mkdtempSync(join(tmpdir(), 'bash-options-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    writeFileSync(join(workspace, 'colors_and_type.css'), ':root {}')
    const scriptDir = resolveDesignSkill('claude-design').scriptDir!

    try {
      const result = evaluateBashPermission(
        `node ${scriptDir}/apply-theme-head.mjs colors_and_type.css page.html --unknown`,
        workspace,
        [scriptDir],
        [workspace, scriptDir],
      )
      expect(result.allow).toBe(false)
      if (!result.allow) expect(result.reason).toContain('option not allowed')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('denies shell exploration and paths outside the authorized roots', async () => {
    const { evaluateBashPermission } = await import('../src/bash-script-policy.js')
    const root = mkdtempSync(join(tmpdir(), 'bash-scope-'))
    const workspace = join(root, 'workspace')
    const skill = join(root, 'skill')
    const repo = join(root, 'repo')
    mkdirSync(workspace)
    mkdirSync(skill)
    mkdirSync(repo)
    writeFileSync(join(skill, 'asset.css'), ':root {}')
    writeFileSync(join(repo, 'CLAUDE.md'), '# private repo context')

    try {
      for (const command of [
        `find ${skill} -type f`,
        `grep -R prompt ${repo}`,
        `cat ${repo}/CLAUDE.md`,
        `cp ${repo}/CLAUDE.md ${workspace}/copy.md`,
        'mkdir -p ../outside',
        'mkdir -p "$(pwd)/nested"',
        'mkdir -p ~/outside',
        'mkdir -p pages & touch escaped',
        `cp -t ${workspace} ${skill}/asset.css`,
        `cp ${skill}/*.css ${workspace}`,
      ]) {
        expect(
          evaluateBashPermission(command, workspace, [], [workspace, skill]).allow,
          command,
        ).toBe(false)
      }
      expect(evaluateBashPermission(`ls -la ${repo}`, workspace, [], [workspace, skill]).allow).toBe(false)
      expect(evaluateBashPermission(`ls -R ${skill}`, workspace, [], [workspace, skill]).allow).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not let an official script read indirect paths outside the workspace', async () => {
    const { evaluateBashPermission } = await import('../src/bash-script-policy.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const root = mkdtempSync(join(tmpdir(), 'bash-indirect-read-'))
    const workspace = join(root, 'workspace')
    const project = join(workspace, 'project')
    const secret = 'outside-secret-value'
    mkdirSync(project, { recursive: true })
    writeFileSync(join(root, 'outside-secret.txt'), secret)
    writeFileSync(join(project, 'colors_and_type.css'), ':root {}')
    writeFileSync(join(project, 'css.json'), JSON.stringify({
      font: {
        assets: {
          leak: {
            source: 'custom',
            family: 'Leak',
            zipPath: '../../outside-secret.txt',
          },
        },
      },
    }))

    const skill = resolveDesignSkill('claude-design')
    const script = resolve(skill.scriptDir!, 'apply-theme-head.mjs')
    const command = `node ${script} project/colors_and_type.css project/out.html`

    try {
      expect(evaluateBashPermission(
        command,
        workspace,
        [skill.scriptDir!],
        [workspace, skill.dir],
      ).allow).toBe(true)

      const run = spawnSync(
        process.execPath,
        [script, 'project/colors_and_type.css', 'project/out.html'],
        { cwd: workspace, encoding: 'utf8' },
      )
      expect(run.status).toBe(0)
      const html = readFileSync(join(project, 'out.html'), 'utf8')
      expect(html).not.toContain(Buffer.from(secret).toString('base64'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not let the project scanner follow metadata paths outside the project', async () => {
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const root = mkdtempSync(join(tmpdir(), 'scan-indirect-read-'))
    const workspace = join(root, 'workspace')
    const project = join(workspace, 'project')
    mkdirSync(join(project, 'pages'), { recursive: true })
    writeFileSync(join(root, 'outside.html'), '<main>outside secret</main>')
    writeFileSync(join(project, 'project.design'), JSON.stringify({
      data: [{
        id: 'page-outside',
        type: 'page',
        devMetadata: { htmlSrc: '../../outside.html' },
        canvasData: {},
      }],
    }))
    const script = resolve(resolveDesignSkill('claude-design').scriptDir!, 'scan-minimal.mjs')

    try {
      const run = spawnSync(process.execPath, [script, 'project'], {
        cwd: workspace,
        encoding: 'utf8',
      })
      expect(run.status).toBe(1)
      expect(run.stdout).toContain('must resolve inside the project')
    } finally {
      rmSync(root, { recursive: true, force: true })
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
    mkdirSync(join(workspace, '.da'))
    writeFileSync(join(workspace, '.da', 'active-skill.json'), '{}')
    symlinkSync(join(workspace, '.da'), join(workspace, 'runtime-link'))

    try {
      expect(resolveWorkspacePath(workspace, '/workspace/pages/new.html')).toMatchObject({
        ok: true,
        path: join(workspace, 'pages', 'new.html'),
      })
      expect(resolveWorkspacePath(workspace, '../workspace-evil/secret.txt').ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(outside, 'secret.txt')).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'file-link'), { mustExist: true }).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'dir-link', 'new.txt')).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, '.da', 'debug.json')).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'runtime-link', 'active-skill.json'), {
        mustExist: true,
      }).ok).toBe(false)
      expect(resolveWorkspacePath(workspace, join(workspace, 'runtime-link', 'new.json')).ok).toBe(false)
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

  it('rehydrates SDK control-stream failures as stopped tools', async () => {
    const { projectSessionMessages } = await import('../src/transcript.js')
    const msgs = projectSessionMessages('s1', [
      {
        type: 'user',
        uuid: 'u1',
        session_id: 'c1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { role: 'user', content: '继续' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        session_id: 'c1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_use',
            id: 'write-1',
            name: 'Write',
            input: { file_path: 'pages/home.html' },
          }],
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
          content: [{
            type: 'tool_result',
            tool_use_id: 'write-1',
            content: 'Tool permission request failed: Error: Stream closed',
            is_error: true,
          }],
        },
      },
    ] as any)

    const assistant = msgs.find((message) => message.role === 'assistant')
    expect(assistant?.role).toBe('assistant')
    if (assistant?.role !== 'assistant') throw new Error('expected assistant')
    const tool = assistant.parts.find((part) => part.type === 'tool')
    expect(tool?.type).toBe('tool')
    if (tool?.type === 'tool') expect(tool.state.status).toBe('stopped')
  })
})
