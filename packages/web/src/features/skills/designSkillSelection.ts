import type { DesignSkillInfo } from '../../types'

export function resolveActiveDesignSkill(
  skills: DesignSkillInfo[],
  selectedId: string | undefined,
): DesignSkillInfo | undefined {
  const selected = selectedId
    ? skills.find((skill) => skill.id === selectedId && skill.selectable)
    : undefined
  return selected ?? skills.find((skill) => skill.isDefault && skill.selectable)
}

export function storedDesignSkillId(skill: DesignSkillInfo | undefined): string | undefined {
  return skill?.isDefault ? undefined : skill?.id
}
