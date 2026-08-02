import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
  mkdirSync(join(workspace, '.da'))
  writeFileSync(join(workspace, '.da', 'active-skill.json'), '{}')
  writeFileSync(join(skill, 'SKILL.md'), '# Skill')
  writeFileSync(join(library, 'tokens.css'), ':root {}')
  writeFileSync(join(repo, 'CLAUDE.md'), '# repo instructions')
  return { workspace, skill, library, repo }
}

describe('design agent prompt and SDK isolation', () => {
  it('only recognizes explicit Design Skill authoring requests', async () => {
    const { isDesignSkillAuthoringRequest } = await import('../src/agent-definitions.js')
    expect(isDesignSkillAuthoringRequest('帮我创建一个设计 Skill')).toBe(true)
    expect(isDesignSkillAuthoringRequest('Create a design skill for editorial sites')).toBe(true)
    expect(isDesignSkillAuthoringRequest('使用 vercel-design skill 创建合同列表页')).toBe(false)
  })

  it('keeps planning and questions without exposing repository discovery paths', async () => {
    const { buildAppendPrompt } = await import('../src/agent-definitions.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const prompt = buildAppendPrompt('/workspace', undefined, resolveDesignSkill('vercel-design'))

    expect(prompt).toContain('AskUserQuestion')
    expect(prompt).toMatch(/组件|交互/)
    expect(prompt).toContain('design-agent-vercel-design:vercel-design')
    expect(prompt).toContain('mcp__host__create_design_project')
    expect(prompt).toContain('mcp__host__validate_host_contract')
    expect(prompt).toContain('不要虚构日期、天气、地点、联系方式')
    expect(prompt).toContain('明确的单页、单轮任务直接完成')
    expect(prompt).toContain('Bash 的 `ls` 列出已授权目录')
    expect(prompt).not.toContain('docs/host-contract.md')
    expect(prompt).not.toContain('.da/active-skill.json')
    expect(prompt).not.toContain('Skill 目录')
    expect(prompt).not.toContain('Read / Write / Edit / Bash / Glob / Grep')
  })

  it('uses Skill authoring completion criteria without requiring a page project', async () => {
    const { buildAppendPrompt } = await import('../src/agent-definitions.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const prompt = buildAppendPrompt(
      '/workspace',
      undefined,
      resolveDesignSkill('claude-design'),
      true,
    )

    expect(prompt).toContain('mcp__host__install_design_skill')
    expect(prompt).toContain('这不是页面生成任务')
    expect(prompt).toContain('不要复制项目目录、权限或 Host tool 协议')
    expect(prompt).not.toContain('mcp__host__create_design_project')
    expect(prompt).not.toContain('pages/*.html` 有实质设计内容')
    expect(prompt).not.toContain('Host Contract 校验无 error')
  })

  it('loads only the active skill and an explicitly selected design library', async () => {
    const { buildAdditionalDirectories } = await import('../src/agent-definitions.js')
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const skill = resolveDesignSkill('vercel-design')

    expect(buildAdditionalDirectories(undefined, skill)).toEqual([skill.dir])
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
    const { resolveDesignSkill } = await import('../src/design-skills.js')
    const { ToolFailureGuard } = await import('../src/tool-failure-guard.js')
    const activeSkill = resolveDesignSkill('vercel-design')
    const guard = new ToolFailureGuard()
    const toolErrors: string[] = []
    const toolErrorMessages: string[] = []
    const loopErrors: string[] = []
    const options = agentModule.buildSdkOptions!({
      sessionId: 'session-test',
      workspacePath: workspace,
      appendPrompt: 'test',
      additionalDirectories: [activeSkill.dir],
      allowedReadRoots: [workspace, activeSkill.dir],
      blockedReadPaths: [join(activeSkill.dir, 'assets', 'vercel-brand.css')],
      designSkill: activeSkill,
      designSkillPluginDir: '/tmp/design-agent-test-plugin',
      allowedSkillIds: new Set([activeSkill.id]),
      extraScriptDirs: [],
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
      allowSkillInstall: false,
      toolFailureGuard: guard,
      onToolError: (toolUseId: string, _code: string, message: string) => {
        toolErrors.push(toolUseId)
        toolErrorMessages.push(message)
      },
      onToolLoopDetected: (message: string) => loopErrors.push(message),
    })

    expect(options.settingSources).toEqual([])
    expect(options.plugins).toEqual([{
      type: 'local',
      path: '/tmp/design-agent-test-plugin',
      skipMcpDiscovery: true,
    }])
    expect(options.allowedTools).toEqual(expect.arrayContaining(['Read', 'Grep', 'Glob']))
    expect(options.allowedTools).not.toContain('mcp__host__install_design_skill')
    expect(options.disallowedTools).toEqual(['Agent', 'Task', 'TaskOutput'])
    expect(options.sandbox).toMatchObject({
      enabled: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [workspace],
        denyWrite: [join(workspace, '.da')],
        denyRead: [join(workspace, '.da'), join(activeSkill.dir, 'assets', 'vercel-brand.css')],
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
      tool_input: { file_path: join(activeSkill.dir, 'SKILL.md'), pages: '' },
      tool_use_id: 'pre-read-empty-pages',
    } as any, 'pre-read-empty-pages', { signal: new AbortController().signal })
    expect(normalizedRead).toMatchObject({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { file_path: join(activeSkill.dir, 'SKILL.md') },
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
      reason: 'User cancelled the questions',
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
      blockedReadPaths: [],
      allowedSkillIds: new Set(['vercel-design']),
      extraScriptDirs: [],
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
    })
    await expect(gate('Read', { file_path: join(skillRoot, 'SKILL.md') }, { toolUseID: 'read-ok' }))
      .resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate('Read', { file_path: join(repo, 'CLAUDE.md') }, { toolUseID: 'read-deny' }))
      .resolves.toMatchObject({ behavior: 'deny' })
  })

  it('hard-blocks reading or recursively searching Vercel CSS implementation', async () => {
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
    const blockedCss = join(skill.dir, 'assets', 'vercel-brand.css')
    const gate = agentModule.createPermissionGate({
      sessionId: 'vercel-policy',
      workspacePath: workspace,
      allowedReadRoots: [workspace, skill.dir],
      blockedReadPaths: [blockedCss],
      allowedSkillIds: new Set([skill.id]),
      extraScriptDirs: [],
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
    })

    await expect(gate('Read', { file_path: blockedCss }, { toolUseID: 'css-read' }))
      .resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate('Grep', { pattern: '--ds-gray', path: skill.dir }, { toolUseID: 'css-grep' }))
      .resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: `${skill.dir}/assets/*` },
      { toolUseID: 'css-glob-absolute-pattern' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: 'assets/*', path: skill.dir },
      { toolUseID: 'css-glob-relative-pattern' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: `${workspace}/*` },
      { toolUseID: 'workspace-root-glob' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: '.da/*' },
      { toolUseID: 'runtime-state-glob' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: '../outside/*' },
      { toolUseID: 'parent-glob' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Glob',
      { pattern: 'references/*', path: skill.dir },
      { toolUseID: 'references-glob' },
    )).resolves.toMatchObject({ behavior: 'allow' })
    await expect(gate(
      'Grep',
      { pattern: 'main', path: workspace },
      { toolUseID: 'workspace-root-grep' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(gate(
      'Read',
      { file_path: join(skill.dir, 'references', 'vercel-brand-guidelines.md') },
      { toolUseID: 'guidelines-read' },
    )).resolves.toMatchObject({ behavior: 'allow' })

    const pluginAlias = join(
      (await import('../src/design-skills.js')).prepareDesignSkillPlugin(skill),
      'skills',
      skill.id,
    )
    const aliasGate = agentModule.createPermissionGate({
      sessionId: 'vercel-plugin-alias',
      workspacePath: workspace,
      allowedReadRoots: [workspace, skill.dir, pluginAlias],
      blockedReadPaths: [blockedCss],
      allowedSkillIds: new Set(['design-agent-vercel-design:vercel-design']),
      extraScriptDirs: [],
      onAskUserQuestion: async () => [],
      waitingForUser: { current: false },
    })
    await expect(aliasGate(
      'Read',
      { file_path: join(pluginAlias, 'references', 'vercel-brand-guidelines.md') },
      { toolUseID: 'alias-guidelines-read' },
    )).resolves.toMatchObject({ behavior: 'allow' })
    await expect(aliasGate(
      'Read',
      { file_path: join(pluginAlias, 'assets', 'vercel-brand.css') },
      { toolUseID: 'alias-css-read' },
    )).resolves.toMatchObject({ behavior: 'deny' })
    await expect(aliasGate(
      'Glob',
      { pattern: join(pluginAlias, 'assets', '*') },
      { toolUseID: 'alias-css-glob' },
    )).resolves.toMatchObject({ behavior: 'deny' })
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
    expect(resolveReadablePath(workspace, join(workspace, '.da', 'active-skill.json'), roots).ok).toBe(false)
    symlinkSync(join(workspace, '.da'), join(workspace, 'runtime-link'))
    expect(resolveReadablePath(
      workspace,
      join(workspace, 'runtime-link', 'active-skill.json'),
      roots,
      { mustExist: true },
    ).ok).toBe(false)
    expect(resolveReadablePath(workspace, join(repo, 'CLAUDE.md'), roots).ok).toBe(false)
    expect(resolveReadablePath(workspace, '../repo/CLAUDE.md', roots).ok).toBe(false)
  })
})
