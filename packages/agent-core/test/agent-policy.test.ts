import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function makeRoots() {
  const root = mkdtempSync(join(tmpdir(), 'agent-policy-'))
  tempRoots.push(root)
  const workspace = join(root, 'workspace')
  const skill = join(root, 'skill')
  const library = join(root, 'library')
  const repo = join(root, 'repo')
  for (const dir of [workspace, skill, library, repo]) mkdirSync(dir)
  writeFileSync(join(workspace, 'page.html'), '<main>ok</main>')
  writeFileSync(join(skill, 'SKILL.md'), '# Skill')
  writeFileSync(join(library, 'tokens.css'), ':root {}')
  writeFileSync(join(repo, 'CLAUDE.md'), '# repo instructions')
  return { workspace, skill, library, repo }
}

describe('design agent prompt and SDK isolation', () => {
  it('keeps the system prompt stable and moves selected Skill guidance into task context', async () => {
    const {
      buildDesignTaskContext,
      buildSystemPrompt,
      composeDesignTaskMessage,
    } = await import('../src/agent-definitions.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const systemPrompt = buildSystemPrompt('design')
    const taskContext = buildDesignTaskContext(
      undefined,
      resolveDesignSkill('vercel-design'),
    )
    const prompt = taskContext.prompt

    expect(systemPrompt).toContain('AskUserQuestion')
    expect(systemPrompt).toMatch(/组件|交互/)
    expect(systemPrompt).toContain('mcp__host__declare_canvas_generation_intent')
    expect(systemPrompt).toContain('mcp__host__validate_host_contract')
    expect(systemPrompt).toContain('deviceType')
    expect(systemPrompt).toContain('preview_frame')
    expect(systemPrompt).toContain('不要在 HTML 内再画手机或浏览器外壳')
    expect(systemPrompt).toContain('任何内容变更都生成新 Frame')
    expect(systemPrompt).toContain('一套完整流程的新版本应创建有明确版本标题的新 Section')
    expect(systemPrompt).toContain('只有用户明确要求给现有分组补充页面')
    expect(systemPrompt).toContain('不需要知道 project、target path、Frame ID、Section ID')
    expect(systemPrompt).toContain('不要混用不同 generation 的来源 Frame')
    expect(systemPrompt).toContain('最新的完整 generation')
    expect(systemPrompt).toContain('应先向用户澄清')
    expect(systemPrompt).toContain('不要虚构日期、天气、地点、联系方式')
    expect(systemPrompt).toContain('明确的单页、单轮任务直接完成')
    expect(systemPrompt).toContain('查找文件和内容使用 Read / Glob / Grep')
    expect(systemPrompt).toContain('读取 HTML、CSS、JavaScript、JSON、Markdown 等文本时不要传 `pages`')
    expect(systemPrompt).toContain('`pages` 仅用于 PDF')
    expect(systemPrompt).toContain('Bash 和任意进程执行不可用')
    expect(systemPrompt).not.toContain('/workspace')
    expect(systemPrompt).not.toContain('vercel-design')
    expect(systemPrompt).not.toContain('# Vercel Design')
    expect(systemPrompt).not.toContain('docs/host-contract.md')
    expect(systemPrompt).not.toContain('.da/active-skill.json')

    expect(prompt).toContain('<selected_design_skill id="vercel-design"')
    expect(prompt).toContain('主指令已由平台直接提供')
    expect(prompt).toContain('# Vercel Design')
    expect(prompt).toContain('supersedes_previous="true"')
    expect(prompt).not.toContain('首先直接调用 Skill 工具')
    expect(prompt).toContain('`../assets/vercel-brand.css`')
    expect(prompt).toContain('由平台只在新建 target 时准备')
    expect(prompt).not.toContain('由平台在回合开始或建项时自动准备')
    expect(taskContext.identity).toMatch(/^[a-f0-9]{64}$/)
    expect(composeDesignTaskMessage('Build a dashboard', taskContext)).toContain(prompt)
    expect(composeDesignTaskMessage(
      'Refine the dashboard',
      taskContext,
      taskContext.identity,
    )).toBe('Refine the dashboard')
    const withCanvasContext = composeDesignTaskMessage(
      'Refine the selected dashboard',
      taskContext,
      taskContext.identity,
      '<canvas_context>{"attachments":[]}</canvas_context>',
    )
    expect(withCanvasContext.match(/<user_request>/g)).toHaveLength(1)
    expect(withCanvasContext).toContain('<canvas_context>')
    expect(withCanvasContext).not.toContain('<platform_task_context>')

    const withSkillAndCanvasContext = composeDesignTaskMessage(
      'Build a dashboard',
      taskContext,
      undefined,
      '<canvas_context>{"attachments":[]}</canvas_context>',
    )
    expect(withSkillAndCanvasContext.match(/<user_request>/g)).toHaveLength(1)
    expect(withSkillAndCanvasContext).toContain(prompt)
    expect(withSkillAndCanvasContext).toContain('<canvas_context>')

    const otherSkillContext = buildDesignTaskContext(
      undefined,
      resolveDesignSkill('od-craft'),
    )
    expect(otherSkillContext.identity).not.toBe(taskContext.identity)
    expect(composeDesignTaskMessage(
      'Refine the dashboard',
      otherSkillContext,
      taskContext.identity,
    )).toContain('<selected_design_skill id="od-craft"')

    const noAssetPrompt = buildDesignTaskContext(
      undefined,
      resolveDesignSkill('claude-design'),
    ).prompt
    expect(noAssetPrompt).not.toContain('Host-owned 项目资产由平台只在新建 target 时准备')
  })

  it('uses Skill authoring completion criteria without requiring a page project', async () => {
    const { buildSystemPrompt } = await import('../src/agent-definitions.js')
    const prompt = buildSystemPrompt('skill_authoring')

    expect(prompt).toContain('mcp__host__install_design_skill')
    expect(prompt).toContain('这不是页面生成任务')
    expect(prompt).toContain('不要复制项目目录、权限或 Host tool 协议')
    expect(prompt).not.toContain('mcp__host__create_design_project')
    expect(prompt).not.toContain('pages/*.html` 有实质设计内容')
    expect(prompt).not.toContain('Host Contract 校验无 error')
  })

  it('does not expose the source Skill directory as an additional read root', async () => {
    const { buildAdditionalDirectories } = await import('../src/agent-definitions.js')
    expect(buildAdditionalDirectories(undefined)).toEqual([])
  })

  it('resolves an explicit design library once and rejects invalid or missing selections', async () => {
    const root = mkdtempSync(join(tmpdir(), 'design-libraries-'))
    tempRoots.push(root)
    const librariesRoot = join(root, 'libraries')
    const libraryPath = join(librariesRoot, 'brand-system')
    const outsideLibraryPath = join(root, 'outside-library')
    mkdirSync(libraryPath, { recursive: true })
    mkdirSync(outsideLibraryPath)
    symlinkSync(outsideLibraryPath, join(librariesRoot, 'linked-library'))
    writeFileSync(join(librariesRoot, 'not-a-directory'), 'invalid')
    writeFileSync(join(libraryPath, 'metadata.json'), JSON.stringify({
      id: 'brand-system',
      name: 'Brand System',
    }))
    const previousRoot = process.env.DESIGN_LIBRARIES_ROOT
    process.env.DESIGN_LIBRARIES_ROOT = librariesRoot

    try {
      const {
        buildAdditionalDirectories,
        buildDesignTaskContext,
      } = await import('../src/agent-definitions.js')
      const { resolveDesignLibrary } = await import('../src/design-libraries.js')
      const { resolveDesignSkill } = await import('../src/design-skills.js')

      expect(resolveDesignLibrary()).toBeUndefined()
      expect(() => resolveDesignLibrary('')).toThrow(/Design library id.*empty/i)
      expect(() => resolveDesignLibrary('../outside')).toThrow(/invalid design library id/i)
      expect(() => resolveDesignLibrary('missing')).toThrow(/not found/i)
      expect(() => resolveDesignLibrary('linked-library')).toThrow(/invalid design library directory/i)
      expect(() => resolveDesignLibrary('not-a-directory')).toThrow(/invalid design library directory/i)

      const library = resolveDesignLibrary('brand-system')
      expect(library).toEqual({
        id: 'brand-system',
        name: 'Brand System',
        path: realpathSync(libraryPath),
      })
      expect(buildAdditionalDirectories(library)).toEqual([realpathSync(libraryPath)])
      expect(buildDesignTaskContext(library, resolveDesignSkill('claude-design')).prompt)
        .toContain(`path: ${realpathSync(libraryPath)}`)
    } finally {
      if (previousRoot === undefined) delete process.env.DESIGN_LIBRARIES_ROOT
      else process.env.DESIGN_LIBRARIES_ROOT = previousRoot
    }
  })

  it('isolates skill authoring from selected Skill context and design tools', async () => {
    const { buildSdkOptions } = await import('../src/agent.js')
    const { ToolFailureGuard } = await import('../src/tool-failure-guard.js')
    const { DEFAULT_AGENT_EXECUTION_CONFIG } = await import('../src/agent-execution-config.js')
    const { workspace } = makeRoots()
    const options = buildSdkOptions({
      sessionId: 'authoring-isolated',
      workspacePath: workspace,
      systemPrompt: 'author a skill',
      additionalDirectories: [],
      allowedReadRoots: [workspace],
      taskKind: 'skill_authoring',
      onAskUserQuestion: async () => [],
      onAskUserInterruption: () => {},
      waitingForUser: { current: false },
      toolFailureGuard: new ToolFailureGuard(),
      onToolError: () => {},
      onToolLoopDetected: () => {},
      executionConfig: DEFAULT_AGENT_EXECUTION_CONFIG,
    })

    expect(options.systemPrompt).toBe('author a skill')
    expect(options.tools).toEqual(['Read', 'Grep', 'Glob', 'AskUserQuestion'])
    expect(options.allowedTools).toBeUndefined()
    expect(options.skills).toBeUndefined()
    expect(options.plugins).toBeUndefined()
    expect(options.additionalDirectories).toEqual([])
    expect(Object.keys(options.mcpServers || {})).toEqual(['host'])
  })

  it('auto-approves safe discovery tools while enforcing every call in PreToolUse', async () => {
    const agentModule = await import('../src/agent.js') as unknown as {
      buildSdkOptions?: (args: Record<string, unknown>) => Record<string, unknown>
      createPermissionGate?: (args: Record<string, unknown>) => (
        toolName: string,
        input: Record<string, unknown>,
        context: { toolUseID: string },
      ) => Promise<{ behavior: string; updatedInput?: Record<string, unknown> }>
    }
    expect(agentModule.buildSdkOptions).toBeTypeOf('function')
    expect(agentModule.createPermissionGate).toBeTypeOf('function')

    const { workspace, skill: skillRoot, repo } = makeRoots()
    const { prepareDesignSkillContextView, resolveDesignSkill } = await import('../src/design-skills.js')
    const { ToolFailureGuard } = await import('../src/tool-failure-guard.js')
    const { DEFAULT_AGENT_EXECUTION_CONFIG } = await import('../src/agent-execution-config.js')
    const activeSkill = resolveDesignSkill('vercel-design')
    const skillContextRoot = prepareDesignSkillContextView(activeSkill)
    const guard = new ToolFailureGuard()
    const toolErrors: string[] = []
    const toolErrorMessages: string[] = []
    const loopErrors: string[] = []
    const options = agentModule.buildSdkOptions!({
      sessionId: 'session-test',
      workspacePath: workspace,
      systemPrompt: 'stable design prompt',
      additionalDirectories: [skillContextRoot],
      allowedReadRoots: [workspace, skillContextRoot],
      designSkill: activeSkill,
      taskKind: 'design',
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
      toolFailureGuard: guard,
      onToolError: (toolUseId: string, _code: string, message: string) => {
        toolErrors.push(toolUseId)
        toolErrorMessages.push(message)
      },
      onToolLoopDetected: (message: string) => loopErrors.push(message),
      executionConfig: DEFAULT_AGENT_EXECUTION_CONFIG,
    })

    expect(options.settingSources).toEqual([])
    expect(options.systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: 'stable design prompt',
      excludeDynamicSections: true,
    })
    expect(options.settings).not.toHaveProperty('env')
    expect(options.env).toMatchObject({
      API_TIMEOUT_MS: String(DEFAULT_AGENT_EXECUTION_CONFIG.apiTimeoutMs),
    })
    expect(options.plugins).toBeUndefined()
    expect(options.skills).toBeUndefined()
    expect(options.allowedTools).toBeUndefined()
    expect(Object.keys(options.mcpServers ?? {})).toEqual(['host', 'design_agent'])
    expect(options.tools).not.toContain('Bash')
    expect(options.tools).not.toContain('Skill')
    expect(options.disallowedTools).toEqual(['Bash', 'Skill'])
    expect(options.sandbox).toMatchObject({
      enabled: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [workspace],
      },
    })
    expect(options.sandbox).not.toHaveProperty('excludedCommands')

    const failureHook = options.hooks?.PostToolUseFailure?.[0]?.hooks[0]
    const preHook = options.hooks?.PreToolUse?.[0]?.hooks[0]
    const postHook = options.hooks?.PostToolUse?.[0]?.hooks[0]
    const permissionDeniedHook = options.hooks?.PermissionDenied?.[0]?.hooks[0]
    expect(failureHook).toBeTypeOf('function')
    expect(preHook).toBeTypeOf('function')
    expect(postHook).toBeTypeOf('function')
    expect(permissionDeniedHook).toBeTypeOf('function')
    const hookInput = {
      hook_event_name: 'PostToolUseFailure',
      session_id: 'claude-session',
      transcript_path: '/tmp/transcript.jsonl',
      cwd: workspace,
      permission_mode: 'default',
      tool_name: 'mcp__host__validate_host_contract',
      tool_input: { workspace_path: workspace },
      error: 'tool error',
    }
    await failureHook!({ ...hookInput, tool_use_id: 'host-fail-1' } as any, 'host-fail-1', { signal: new AbortController().signal })
    const guided = await failureHook!({ ...hookInput, tool_use_id: 'host-fail-2' } as any, 'host-fail-2', { signal: new AbortController().signal })
    expect(guided).toMatchObject({
      hookSpecificOutput: { hookEventName: 'PostToolUseFailure' },
    })
    const denied = await preHook!({
      ...hookInput,
      hook_event_name: 'PreToolUse',
      tool_use_id: 'host-fail-3',
    } as any, 'host-fail-3', { signal: new AbortController().signal })
    expect(denied).toMatchObject({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
    })
    expect(toolErrors).toEqual(['host-fail-1', 'host-fail-2', 'host-fail-3'])
    expect(loopErrors).toEqual([])

    const pathDenied = await preHook!({
      ...hookInput,
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_input: { file_path: join(repo, 'CLAUDE.md') },
      tool_use_id: 'pre-read-deny',
    } as any, 'pre-read-deny', { signal: new AbortController().signal })
    expect(pathDenied).toMatchObject({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
    })
    expect(toolErrors.at(-1)).toBe('pre-read-deny')

    const normalizedRead = await preHook!({
      ...hookInput,
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_input: { file_path: join(skillContextRoot, 'SKILL.md'), pages: '' },
      tool_use_id: 'pre-read-empty-pages',
    } as any, 'pre-read-empty-pages', { signal: new AbortController().signal })
    expect(normalizedRead).toMatchObject({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { file_path: join(skillContextRoot, 'SKILL.md') },
      },
    })
    expect((normalizedRead as any).hookSpecificOutput.updatedInput).not.toHaveProperty('pages')

    const errorCountAfterPreDeny = toolErrors.length
    await permissionDeniedHook!({
      ...hookInput,
      hook_event_name: 'PermissionDenied',
      tool_name: 'Read',
      tool_input: { file_path: join(repo, 'CLAUDE.md') },
      tool_use_id: 'pre-read-deny',
      reason: 'permission denied',
    } as any, 'pre-read-deny', { signal: new AbortController().signal })
    expect(toolErrors).toHaveLength(errorCountAfterPreDeny)

    const failuresBeforeQuestionCancel = guard.failureCount
    await permissionDeniedHook!({
      ...hookInput,
      hook_event_name: 'PermissionDenied',
      tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'Pick one' }] },
      tool_use_id: 'question-cancelled',
      reason: 'ASK_USER_CANCELLED: the host cancelled the pending question.',
    } as any, 'question-cancelled', { signal: new AbortController().signal })
    expect(guard.failureCount).toBe(failuresBeforeQuestionCancel)
    expect(toolErrors).toHaveLength(errorCountAfterPreDeny)

    await postHook!({
      ...hookInput,
      hook_event_name: 'PostToolUse',
      tool_use_id: 'mcp-specific-error',
      tool_input: { workspace_path: workspace, check: 'specific' },
      tool_response: {
        isError: true,
        structuredContent: { ok: false, error: 'specific host contract error' },
      },
    } as any, 'mcp-specific-error', { signal: new AbortController().signal })
    expect(toolErrorMessages.at(-1)).toBe('specific host contract error')

    const gate = agentModule.createPermissionGate!({
      sessionId: 'session-test',
      workspacePath: workspace,
      allowedReadRoots: [workspace, skillRoot],
      allowedToolNames: new Set(['Read', 'Grep', 'Glob', 'AskUserQuestion']),
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
    })
    await expect(gate('Read', { file_path: join(skillRoot, 'SKILL.md') }, { toolUseID: 'read-ok' }))
      .resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate('Read', { file_path: join(repo, 'CLAUDE.md') }, { toolUseID: 'read-deny' }))
      .resolves.toMatchObject({ behavior: 'deny' })
  })

  it('exposes only the filtered Skill context view and keeps Host project assets private', async () => {
    const agentModule = await import('../src/agent.js') as unknown as {
      createPermissionGate: (args: Record<string, unknown>) => (
        toolName: string,
        input: Record<string, unknown>,
        context: { toolUseID: string },
      ) => Promise<{ behavior: string }>
    }
    const { workspace } = makeRoots()
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const skill = resolveDesignSkill('vercel-design')
    const projectAsset = join(skill.dir, 'project-assets', 'vercel-brand.css')
    const contextView = (await import('../src/design-skills.js'))
      .prepareDesignSkillContextView(skill)
    const gate = agentModule.createPermissionGate({
      sessionId: 'vercel-policy',
      workspacePath: workspace,
      allowedReadRoots: [workspace, contextView],
      allowedToolNames: new Set(['Read', 'Grep', 'Glob', 'AskUserQuestion']),
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
    })

    await expect(gate('Read', { file_path: projectAsset }, { toolUseID: 'asset-read' }))
      .resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate('Grep', { pattern: '--ds-gray', path: skill.dir }, { toolUseID: 'asset-grep' }))
      .resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: `${skill.dir}/project-assets/*` },
      { toolUseID: 'asset-glob' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: `${workspace}/*` },
      { toolUseID: 'workspace-root-glob' },
    )).resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate(
      'Glob',
      { pattern: '../outside/*' },
      { toolUseID: 'parent-glob' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: '{pages/**,../../outside/**}' },
      { toolUseID: 'brace-parent-glob' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: '@(pages/**|/etc/**)' },
      { toolUseID: 'extglob-absolute-branch' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: '{pages,assets}/**/*.{html,css}' },
      { toolUseID: 'safe-brace-glob' },
    )).resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate(
      'Glob',
      { pattern: 'references/*', path: contextView },
      { toolUseID: 'references-glob' },
    )).resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate(
      'Grep',
      { pattern: 'main', path: workspace },
      { toolUseID: 'workspace-root-grep' },
    )).resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate(
      'Read',
      { file_path: join(contextView, 'references', 'vercel-brand-guidelines.md') },
      { toolUseID: 'guidelines-read' },
    )).resolves.toMatchObject({ behavior: 'allow' })
    const aliasGate = agentModule.createPermissionGate({
      sessionId: 'vercel-context-view',
      workspacePath: workspace,
      allowedReadRoots: [workspace, contextView],
      allowedToolNames: new Set(['Read', 'Grep', 'Glob', 'AskUserQuestion']),
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
    })
    await expect(aliasGate(
      'Read',
      { file_path: join(contextView, 'references', 'vercel-brand-guidelines.md') },
      { toolUseID: 'alias-guidelines-read' },
    )).resolves.toMatchObject({ behavior: 'allow' })
    await expect(aliasGate(
      'Read',
      { file_path: join(contextView, 'project-assets', 'vercel-brand.css') },
      { toolUseID: 'alias-css-read' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(aliasGate(
      'Glob',
      { pattern: join(contextView, 'project-assets', '*') },
      { toolUseID: 'alias-css-glob' },
    )).resolves.toMatchObject({ behavior: 'deny' })
  })

  it('uses the SDK interrupt result when a pending question times out', async () => {
    const { createPermissionGate } = await import('../src/agent.js')
    const { AppError, appError } = await import('@design-agent/shared')
    const { workspace } = makeRoots()
    const interruptions: Array<{ kind: string }> = []
    const gate = createPermissionGate({
      sessionId: 'question-timeout',
      workspacePath: workspace,
      allowedReadRoots: [workspace],
      allowedToolNames: new Set(['AskUserQuestion']),
      onAskUserQuestion: async () => {
        throw new AppError(appError('ASK_USER_TIMEOUT'))
      },
      onAskUserInterruption: (interruption) => interruptions.push(interruption),
      waitingForUser: { current: false },
    })

    await expect(gate('AskUserQuestion', {
      questions: [{
        question: 'Choose one',
        options: [{ label: 'A' }, { label: 'B' }],
      }],
    }, { toolUseID: 'question-1' } as never)).resolves.toMatchObject({
      behavior: 'deny',
      interrupt: true,
      message: expect.stringContaining('ASK_USER_TIMEOUT'),
    })
    expect(interruptions).toEqual([{ kind: 'timeout', message: expect.any(String) }])
  })

  it('allows reading Host files but denies mutating contract metadata and manifest assets', async () => {
    const { createPermissionGate } = await import('../src/agent.js')
    const { workspace } = makeRoots()
    const project = join(workspace, 'project')
    mkdirSync(join(project, 'pages'), { recursive: true })
    mkdirSync(join(project, 'assets'), { recursive: true })
    const designPath = join(project, 'project.design')
    const assetPath = join(project, 'assets', 'brand.css')
    const pagePath = join(project, 'pages', 'index.html')
    writeFileSync(designPath, '{}')
    writeFileSync(assetPath, ':root {}')
    writeFileSync(pagePath, '<main></main>')
    const gate = createPermissionGate({
      sessionId: 'host-owned-files',
      workspacePath: workspace,
      allowedReadRoots: [workspace],
      allowedToolNames: new Set(['Read', 'Write', 'Edit']),
      hostOwnedProjectAssetPaths: ['assets/brand.css'],
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
    })

    await expect(gate('Read', { file_path: designPath }, { toolUseID: 'read-design' } as never))
      .resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate('Read', { file_path: assetPath }, { toolUseID: 'read-asset' } as never))
      .resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate('Edit', { file_path: designPath }, { toolUseID: 'edit-design' } as never))
      .resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate('Edit', { file_path: assetPath }, { toolUseID: 'edit-asset' } as never))
      .resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate('Edit', { file_path: pagePath }, { toolUseID: 'edit-page' } as never))
      .resolves.toMatchObject({ behavior: 'allow' })
  })

  it('keeps discovery read-only and opens writes only for accepted Canvas targets', async () => {
    const { createPermissionGate } = await import('../src/agent.js')
    const { workspace } = makeRoots()
    const sourcePage = join(workspace, 'source', 'pages', 'home.html')
    const targetPage = join(workspace, 'draft', 'pages', 'home.html')
    mkdirSync(join(workspace, 'source', 'pages'), { recursive: true })
    mkdirSync(join(workspace, 'draft', 'pages'), { recursive: true })
    writeFileSync(sourcePage, '<main>source</main>')
    writeFileSync(targetPage, '<main></main>')
    const writeRoots = { current: [] as string[] }
    const gate = createPermissionGate({
      sessionId: 'canvas-manifest',
      workspacePath: workspace,
      allowedReadRoots: [workspace],
      allowedWriteRoots: () => writeRoots.current,
      allowedToolNames: new Set(['Read', 'Write', 'Edit']),
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
    })

    await expect(gate('Read', { file_path: sourcePage }, { toolUseID: 'read-source' } as never))
      .resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate('Edit', { file_path: sourcePage }, { toolUseID: 'edit-source' } as never))
      .resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate('Edit', { file_path: targetPage }, { toolUseID: 'edit-before-intent' } as never))
      .resolves.toMatchObject({ behavior: 'deny' })

    writeRoots.current = [targetPage, join(workspace, 'draft', 'assets')]
    await expect(gate('Edit', { file_path: targetPage }, { toolUseID: 'edit-target' } as never))
      .resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate('Edit', { file_path: sourcePage }, { toolUseID: 'edit-source-late' } as never))
      .resolves.toMatchObject({ behavior: 'deny' })
  })
})

describe('readable path policy', () => {
  it('allows workspace, active skill, and selected library but denies repository paths', async () => {
    const { resolveReadablePath } = await import('../src/path-safety.js')
    const { workspace, skill, library, repo } = makeRoots()
    const roots = [workspace, skill, library]

    expect(resolveReadablePath(workspace, join(workspace, 'page.html'), roots).ok).toBe(true)
    expect(resolveReadablePath(workspace, join(skill, 'SKILL.md'), roots).ok).toBe(true)
    expect(resolveReadablePath(workspace, join(library, 'tokens.css'), roots).ok).toBe(true)
    expect(resolveReadablePath(workspace, join(repo, 'CLAUDE.md'), roots).ok).toBe(false)
    expect(resolveReadablePath(workspace, '../repo/CLAUDE.md', roots).ok).toBe(false)
  })

  it('preserves path failure categories for the policy layer', async () => {
    const {
      resolveReadablePath,
      resolveWorkspacePath,
      resolveWorkspaceWritePath,
      validateGlobPattern,
    } = await import('../src/path-safety.js')
    const { workspace, repo } = makeRoots()

    expect(resolveReadablePath(workspace, '', [workspace])).toMatchObject({
      ok: false,
      reason: 'invalid_input',
    })
    expect(resolveReadablePath(workspace, join(workspace, 'missing.txt'), [workspace], {
      mustExist: true,
    })).toMatchObject({ ok: false, reason: 'not_found' })
    expect(resolveReadablePath(workspace, join(repo, 'CLAUDE.md'), [workspace]))
      .toMatchObject({ ok: false, reason: 'outside_scope' })
    expect(resolveWorkspacePath(workspace, join(workspace, 'missing.txt'), { mustExist: true }))
      .toMatchObject({ ok: false, reason: 'not_found' })
    expect(resolveWorkspaceWritePath(workspace, '/workspace/project.design'))
      .toMatchObject({ ok: false, reason: 'permission' })
    expect(validateGlobPattern('')).toMatchObject({ ok: false, reason: 'invalid_input' })
    expect(validateGlobPattern('../outside/**')).toMatchObject({ ok: false, reason: 'outside_scope' })
  })

  it('maps discovery and mutation failures to their stable tool codes', async () => {
    const { createPermissionGate } = await import('../src/agent.js')
    const { workspace, repo } = makeRoots()
    const errors: Array<{ code: string; message: string }> = []
    const gate = createPermissionGate({
      sessionId: 'typed-path-errors',
      workspacePath: workspace,
      allowedReadRoots: [workspace],
      allowedToolNames: new Set(['Read', 'Grep', 'Glob', 'Edit']),
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
      onToolError: (_id: string, code: string, message: string) => errors.push({ code, message }),
    })

    await gate('Read', {}, { toolUseID: 'missing-read-path' } as never)
    await gate('Read', { file_path: join(workspace, 'missing.txt') }, { toolUseID: 'missing-read-file' } as never)
    await gate('Read', { file_path: join(repo, 'CLAUDE.md') }, { toolUseID: 'outside-read' } as never)
    await gate('Grep', {}, { toolUseID: 'missing-grep-pattern' } as never)
    await gate('Glob', { pattern: '../outside/**' }, { toolUseID: 'outside-glob' } as never)
    await gate('Edit', { file_path: '/workspace/project.design' }, { toolUseID: 'host-owned-edit' } as never)

    expect(errors.map(({ code }) => code)).toEqual([
      'TOOL_INVALID_INPUT',
      'TOOL_RESOURCE_NOT_FOUND',
      'TOOL_PATH_DENIED',
      'TOOL_INVALID_INPUT',
      'TOOL_PATH_DENIED',
      'TOOL_PERMISSION_DENIED',
    ])
  })
})
