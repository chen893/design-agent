import { describe, expect, it } from 'vitest'
import { DesignSkillInfoListSchema, type DesignSkillInfo } from '@design-agent/shared'
import {
  addedUserDesignSkills,
  resolveActiveDesignSkill,
  storedDesignSkillId,
} from '../src/features/skills/designSkillSelection'

function skill(overrides: Partial<DesignSkillInfo>): DesignSkillInfo {
  return {
    id: 'arbitrary-skill',
    name: 'Arbitrary skill',
    description: '',
    label: 'Arbitrary',
    summary: '',
    source: 'builtin',
    selectable: true,
    isDefault: false,
    ...overrides,
  }
}

describe('Design Skill selection', () => {
  it('derives the default from server metadata rather than a fixed id', () => {
    const defaultSkill = skill({ id: 'server-selected-default', isDefault: true })
    const skills = [skill({ id: 'claude-design' }), defaultSkill]

    expect(resolveActiveDesignSkill(skills, undefined)).toBe(defaultSkill)
    expect(storedDesignSkillId(defaultSkill)).toBeUndefined()
  })

  it('falls back to the selectable default when a saved selection is unavailable', () => {
    const defaultSkill = skill({ id: 'default', isDefault: true })
    const unavailable = skill({ id: 'disabled', selectable: false })

    expect(resolveActiveDesignSkill([defaultSkill, unavailable], unavailable.id)).toBe(defaultSkill)
  })

  it('rejects a list whose declared default cannot be selected', () => {
    const parsed = DesignSkillInfoListSchema.safeParse([
      skill({ id: 'disabled-default', isDefault: true, selectable: false }),
    ])

    expect(parsed.success).toBe(false)
  })

  it('finds only newly installed user skills', () => {
    const existing = skill({ id: 'existing', source: 'user' })
    const added = skill({ id: 'added', source: 'user' })
    const builtin = skill({ id: 'builtin', source: 'builtin' })

    expect(addedUserDesignSkills(
      [existing, added, builtin],
      new Set([existing.id]),
    )).toEqual([added])
  })
})
