/** 预填「用对话创建自定义设计 Skill」草稿（对齐 UX plan） */
export const CREATE_DESIGN_SKILL_DRAFT = `请按 skill-creator 流程，帮我创建一个自定义设计 Skill。

目标：
- （用一句话描述：给谁用、产出什么页面/风格）

要求：
1. 先问清触发场景与边界，再起草 SKILL.md
2. Skill 只写设计领域知识、触发条件、工作流和专属资源；不要复制项目目录、权限或 Host tool 协议
3. 自审后调用 mcp__host__install_design_skill 安装
4. 装好后告诉我 skillId，并提示我在输入框旁选用
`

export const DEFAULT_DESIGN_SKILL_ID = 'claude-design'

export function isCreateDesignSkillDraft(text: string): boolean {
  const t = text.trim()
  return t.includes('创建一个自定义设计 Skill') && t.includes('mcp__host__install_design_skill')
}
