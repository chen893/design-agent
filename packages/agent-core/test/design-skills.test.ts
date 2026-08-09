import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

describe('design-skills', () => {
  let dataRoot: string
  const prevEnv = process.env.DESIGN_AGENT_DATA_ROOT

  beforeEach(() => {
    dataRoot = mkdtempSync(join(tmpdir(), 'design-skills-'))
    process.env.DESIGN_AGENT_DATA_ROOT = dataRoot
  })

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.DESIGN_AGENT_DATA_ROOT
    else process.env.DESIGN_AGENT_DATA_ROOT = prevEnv
    rmSync(dataRoot, { recursive: true, force: true })
  })

  it('lists named builtins with label/summary and installs user skill', async () => {
    const {
      listDesignSkills,
      installUserDesignSkill,
      uninstallUserDesignSkill,
      prepareDesignSkillForRun,
      prepareDesignSkillContextView,
      DEFAULT_DESIGN_SKILL_ID,
      BUILTIN_DESIGN_SKILL_IDS,
    } = await import('../src/design-skills.js')

    expect(DEFAULT_DESIGN_SKILL_ID).toBe('claude-design')

    const listed = listDesignSkills()
    const builtins = listed.filter((s) => s.source === 'builtin')
    expect(builtins.map((s) => s.id).sort()).toEqual([...BUILTIN_DESIGN_SKILL_IDS].sort())
    for (const id of BUILTIN_DESIGN_SKILL_IDS) {
      const hit = builtins.find((s) => s.id === id)
      expect(hit).toBeTruthy()
      expect(hit!.label.length).toBeGreaterThan(0)
      expect(hit!.summary.length).toBeGreaterThan(0)
      expect(hit!.version).toBeUndefined()
      const skillDir = prepareDesignSkillForRun(id).dir
      expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf-8')).not.toContain('docs/host-contract.md')
      expect(existsSync(join(skillDir, 'file-specs'))).toBe(false)
    }
    const def = builtins.find((s) => s.id === DEFAULT_DESIGN_SKILL_ID)
    expect(def?.label).toContain('默认')

    expect(prepareDesignSkillForRun().id).toBe(DEFAULT_DESIGN_SKILL_ID)
    expect(prepareDesignSkillForRun(null).id).toBe(DEFAULT_DESIGN_SKILL_ID)
    expect(() => prepareDesignSkillForRun('')).toThrow(/Design Skill id.*empty/i)
    expect(() => prepareDesignSkillForRun('missing')).toThrow(/not installed/i)
    expect(() => prepareDesignSkillForRun('../outside')).toThrow(/invalid Design Skill id/i)

    const vercel = prepareDesignSkillForRun('vercel-design')
    expect(vercel.id).toBe('vercel-design')
    expect(existsSync(join(vercel.dir, 'references', 'vercel-brand-guidelines.md'))).toBe(true)
    expect(existsSync(join(vercel.dir, 'project-assets', 'vercel-brand.css'))).toBe(true)
    expect(vercel.projectAssets).toEqual([{
      source: 'project-assets/vercel-brand.css',
      path: 'assets/vercel-brand.css',
      href: '../assets/vercel-brand.css',
    }])
    const contextView = prepareDesignSkillContextView(vercel)
    expect(contextView).toContain('runtime-skill-contexts')
    expect(lstatSync(contextView).isDirectory()).toBe(true)
    expect(existsSync(join(contextView, 'SKILL.md'))).toBe(true)
    expect(existsSync(join(contextView, 'references', 'vercel-brand-guidelines.md'))).toBe(true)
    expect(existsSync(join(contextView, 'project-assets'))).toBe(false)
    expect(existsSync(join(contextView, 'script'))).toBe(false)
    expect(existsSync(join(contextView, 'SOURCE.txt'))).toBe(false)
    expect(existsSync(join(contextView, '.claude-plugin'))).toBe(false)
    writeFileSync(join(contextView, '.unexpected'), 'tampered')
    expect(() => prepareDesignSkillContextView(vercel)).toThrow(/forbidden entry/)

    const bad = installUserDesignSkill({
      skillId: 'brand-x',
      skillMd: '---\nname: brand-x\n---\n\n# hi\n',
    })
    expect(bad.ok).toBe(false)

    const collide = installUserDesignSkill({
      skillId: 'claude-design',
      skillMd: '---\nname: x\ndescription: test\n---\n\n# Test\n',
    })
    expect(collide.ok).toBe(false)

    const ok = installUserDesignSkill({
      skillId: 'brand-x',
      skillMd: '---\nname: brand-x\ndescription: Brand design for landing pages\n---\n\n# Brand workflow\n',
    })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(existsSync(join(ok.path, 'SKILL.md'))).toBe(true)
    const userListed = listDesignSkills().find((s) => s.id === 'brand-x')
    expect(userListed?.label).toBe('brand-x')
    expect(userListed?.summary.length).toBeGreaterThan(0)

    const resolved = prepareDesignSkillForRun('brand-x')
    expect(resolved.id).toBe('brand-x')
    expect(resolved.source).toBe('user')
    expect(readFileSync(join(resolved.dir, 'SKILL.md'), 'utf-8')).not.toContain('Host Contract')

    const userContextView = prepareDesignSkillContextView(resolved)
    expect(existsSync(join(userContextView, 'SKILL.md'))).toBe(true)
    writeFileSync(
      join(resolved.dir, 'SKILL.md'),
      '---\nname: brand-x\ndescription: Updated brand workflow\n---\n\n# Updated workflow\n',
    )
    const updatedContextView = prepareDesignSkillContextView(
      prepareDesignSkillForRun('brand-x'),
    )
    expect(updatedContextView).not.toBe(userContextView)
    expect(readFileSync(join(userContextView, 'SKILL.md'), 'utf8')).toContain('# Brand workflow')
    expect(readFileSync(join(updatedContextView, 'SKILL.md'), 'utf8')).toContain('# Updated workflow')

    const builtin = prepareDesignSkillForRun('design-prompts')
    expect(builtin.id).toBe('design-prompts')
    expect(builtin.source).toBe('builtin')
    expect(builtin.dir).toContain('design-prompts')

    const taste = prepareDesignSkillForRun('design-taste-frontend')
    const tasteSkillMd = readFileSync(join(taste.dir, 'SKILL.md'), 'utf-8')
    expect(tasteSkillMd).toContain('单页 HTML 技术门禁')
    expect(tasteSkillMd).toContain('CDN')
    expect(tasteSkillMd).not.toContain('npm install')
    expect(tasteSkillMd).not.toContain('motion/react')
    expect(tasteSkillMd).not.toContain('"use client"')

    expect(uninstallUserDesignSkill('brand-x').ok).toBe(true)
    expect(() => prepareDesignSkillForRun('brand-x')).toThrow(/not installed/i)
  })
})
