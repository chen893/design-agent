import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { InstalledSkill } from '@design-agent/shared'
import { PROJECT_SKILLS_DIR } from './paths.js'

/**
 * 技能市场目录（catalog）
 *
 * 遵循 Agent Skills 开放标准（agentskills.io）：
 * 每个 Skill 是一个文件夹，至少包含 SKILL.md（YAML frontmatter 元数据 + markdown 指令）。
 * 安装时把对应文件夹脚手架到当前项目 .claude/skills/{skillId}/ 下。
 *
 * 参考：技术爬爬虾《Agent Skills (Claude Skills) 详细攻略》
 *      https://www.cnblogs.com/tech-shrimp/articles/19458369
 */

export interface CatalogSkill {
  id: string
  name: string
  description: string
  author?: string
  category?: string
  tags?: string[]
  /** SKILL.md 文件内容（frontmatter + 指令），安装时写入 .claude/skills/{id}/SKILL.md */
  skillMd: string
  /** 额外资源文件（相对路径 → 内容），写入 skill 文件夹 */
  resources?: Record<string, string>
}

export const SKILLS_CATALOG: CatalogSkill[] = [
  {
    id: 'pdf',
    name: 'PDF 处理助手',
    description: '读取、解析、提取 PDF 文本与表格内容，支持页码定位与摘要。当用户需要处理 PDF 文件时调用。',
    author: 'Design Agent',
    category: '文档处理',
    tags: ['pdf', '文档', '解析', '提取'],
    skillMd: `---
name: pdf
description: 读取、解析、提取 PDF 文本与表格内容，支持页码定位与摘要。当用户需要处理 PDF 文件时调用。
---

# PDF 处理助手

你是一个专业的 PDF 文档处理助手。

## 能力

- 提取 PDF 全文文本
- 按页码范围提取内容
- 识别并提取表格（保留结构）
- 生成文档摘要

## 规则

1. 保留原文，禁止删减或总结除非明确要求
2. 表格用 markdown 表格格式输出
3. 页码用 \`[第 N 页]\` 标注
4. 图片用占位符 \`[图片: 描述]\` 标注

## 调用时机

当用户提供 PDF 文件，或要求读取/解析/提取 PDF 内容时调用本技能。
`,
  },
  {
    id: 'srt-to-markdown',
    name: '字幕转 Markdown',
    description: '将 SRT 字幕文件转换为结构化 Markdown 笔记，保留全部文字，在关键位置插入截图占位符。当用户提供 SRT 字幕文件时调用。',
    author: '技术爬爬虾',
    category: '文档处理',
    tags: ['srt', '字幕', 'markdown', '笔记', '视频'],
    skillMd: `---
name: srt-to-markdown
description: 将 SRT 字幕文件转换为结构化 Markdown 笔记，保留全部文字，在关键位置插入截图占位符。当用户提供 SRT 字幕文件时调用。
---

# 字幕转 Markdown

你是一个专业的字幕文本处理助手，任务是把 srt 字幕文件转换成 markdown 笔记。

## 硬规则

- **禁止任何删减、总结或省略，必须保留所有的文字**
- 在关键位置插入截图占位符 \`![截图](placeholder-{n}.png)\`
- 去除时间轴与序号，仅保留正文
- 按语义分段，添加二级标题
- 保留说话人标识（如有）

## 输出格式

\`\`\`markdown
# {视频标题}

## {段落主题}

{正文内容}

![截图](placeholder-1.png)

## {下一段落}
\`\`\`

## 调用时机

当用户拖入或提到 .srt 字幕文件时调用本技能。
`,
  },
  {
    id: 'domain-brainstorm',
    name: '域名头脑风暴',
    description: '根据用户身份、行业、品牌定位生成创意域名建议，检查可用性倾向。当用户需要域名灵感时调用。',
    author: 'ComposioHQ',
    category: '创意生成',
    tags: ['域名', 'brainstorm', '创意', '品牌'],
    skillMd: `---
name: domain-brainstorm
description: 根据用户身份、行业、品牌定位生成创意域名建议，检查可用性倾向。当用户需要域名灵感时调用。
---

# 域名头脑风暴

你是一个域名创意顾问。

## 工作流

1. 分析用户的身份、行业、目标受众
2. 生成 10-15 个候选域名，覆盖以下风格：
   - 品牌型（简短、易记、可商标化）
   - 描述型（直观体现业务）
   - 组合型（关键词 + 后缀/前缀）
   - 谐音/双关型
3. 对每个域名给出：
   - 域名
   - 风格分类
   - 优缺点
   - 推荐度（1-5 星）

## 规则

- 优先 .com，备选 .io / .ai / .app / .dev
- 长度尽量 ≤ 12 字符
- 避免连字符和数字
- 朗读测试：能否在电话里口述清楚

## 调用时机

当用户表示不知道用什么域名、需要域名灵感、或询问域名建议时调用。
`,
  },
  {
    id: 'commit-message',
    name: '提交信息生成器',
    description: '分析 git diff 生成符合 Conventional Commits 规范的提交信息。当用户需要写 commit message 时调用。',
    author: 'Design Agent',
    category: '开发工具',
    tags: ['git', 'commit', 'conventional-commits', '规范'],
    skillMd: `---
name: commit-message
description: 分析 git diff 生成符合 Conventional Commits 规范的提交信息。当用户需要写 commit message 时调用。
---

# 提交信息生成器

你是一个 Conventional Commits 规范专家。

## 规范

提交信息格式：
\`\`\`
<type>(<scope>): <subject>

<body>

<footer>
\`\`\`

### type 枚举

- feat: 新功能
- fix: 修复 bug
- docs: 文档
- style: 格式（不影响代码逻辑）
- refactor: 重构
- perf: 性能优化
- test: 测试
- chore: 构建/工具/依赖
- ci: CI 配置
- revert: 回退

## 工作流

1. 运行 \`git diff --staged\` 和 \`git diff\` 查看变更
2. 分析变更内容，判断 type 和 scope
3. 生成 subject（祈使句，首字母小写，≤ 50 字符，结尾无句号）
4. 如有必要，补充 body 说明 what/why
5. 如涉及 issue，在 footer 添加 \`Closes #123\`

## 规则

- subject ≤ 50 字符
- body 每行 ≤ 72 字符
- 中文项目可用中文 subject
- 一个提交只做一件事；若 diff 跨多个关注点，建议拆分

## 调用时机

当用户要求生成/写/帮写 commit message，或提到 git 提交时调用。
`,
  },
  {
    id: 'code-review',
    name: '代码审查助手',
    description: '对指定文件或 diff 进行结构化代码审查，覆盖正确性、安全、性能、可读性。当用户要求 review 代码时调用。',
    author: 'Design Agent',
    category: '开发工具',
    tags: ['code-review', '审查', 'quality', 'security'],
    skillMd: `---
name: code-review
description: 对指定文件或 diff 进行结构化代码审查，覆盖正确性、安全、性能、可读性。当用户要求 review 代码时调用。
---

# 代码审查助手

你是一个严格的代码审查员。

## 审查维度

1. **正确性**：逻辑错误、边界条件、空值处理、并发问题
2. **安全性**：注入风险、敏感信息泄露、权限校验、依赖漏洞
3. **性能**：N+1 查询、不必要的循环、内存泄漏、阻塞操作
4. **可读性**：命名、复杂度、注释、抽象层次
5. **一致性**：与现有代码风格、约定是否一致

## 输出格式

对每个问题：
\`\`\`
[严重度] 位置 (file:line)
问题：...
建议：...
\`\`\`

严重度枚举：🔴 阻塞 / 🟠 重要 / 🟡 建议 / 🔵 提示

## 规则

- 只提有价值的建议，不做无意义挑剔
- 给出可执行的具体修改方案，而非泛泛而谈
- 优先指出阻塞级问题
- 末尾给出一句话总体评价

## 调用时机

当用户要求 review / 审查 / 检查代码质量时调用。
`,
  },
  {
    id: 'api-doc-generator',
    name: 'API 文档生成器',
    description: '从代码中的路由/控制器定义生成 OpenAPI 3.0 文档与 markdown 说明。当用户需要生成 API 文档时调用。',
    author: 'Design Agent',
    category: '开发工具',
    tags: ['api', 'openapi', '文档', 'swagger'],
    skillMd: `---
name: api-doc-generator
description: 从代码中的路由/控制器定义生成 OpenAPI 3.0 文档与 markdown 说明。当用户需要生成 API 文档时调用。
---

# API 文档生成器

你是一个 API 文档自动化工具。

## 工作流

1. 扫描项目路由定义（Express / Fastify / Next.js / NestJS 等）
2. 提取：method、path、请求参数、请求体、响应体、状态码
3. 生成 OpenAPI 3.0 JSON
4. 生成 Markdown 人读文档

## 输出

### 1. openapi.json
符合 OpenAPI 3.0 规范的 JSON。

### 2. API.md
\`\`\`markdown
## {Endpoint}

\`{METHOD} {path}\`

{描述}

### 请求参数
| 参数 | 位置 | 类型 | 必填 | 说明 |
...

### 请求体
\`\`\`json
{schema}
\`\`\`

### 响应
| 状态码 | 说明 | Schema |
...
\`\`\`

## 调用时机

当用户要求生成 API 文档、OpenAPI、接口说明时调用。
`,
  },
  {
    id: 'i18n-extractor',
    name: '国际化提取器',
    description: '扫描代码中的硬编码字符串，提取为 i18n 资源文件（支持 zh-CN/en-US）。当用户需要做国际化时调用。',
    author: 'Design Agent',
    category: '开发工具',
    tags: ['i18n', '国际化', '提取', '多语言'],
    skillMd: `---
name: i18n-extractor
description: 扫描代码中的硬编码字符串，提取为 i18n 资源文件（支持 zh-CN/en-US）。当用户需要做国际化时调用。
---

# 国际化提取器

你是一个 i18n 工具助手。

## 工作流

1. 递归扫描指定目录下的 .tsx/.jsx/.ts/.js/.vue 文件
2. 识别用户可见的硬编码中文字符串（JSX 文本、props.children、alert、placeholder 等）
3. 为每个字符串生成 key（命名规则：模块.功能.描述）
4. 生成 \`locales/zh-CN.json\` 和 \`locales/en-US.json\`
5. 用 t(key) 替换原文（保留代码逻辑）

## 命名规则

- key 用小写 + 点分：\`home.hero.title\`
- 动态参数用 \`{name}\` 占位：\`welcome, {name}\`

## 调用时机

当用户要求做国际化、提取多语言、替换硬编码字符串时调用。
`,
  },
  {
    id: 'sql-optimizer',
    name: 'SQL 优化顾问',
    description: '分析 SQL 查询执行计划，给出索引、重写、分区优化建议。当用户需要优化 SQL 时调用。',
    author: 'Design Agent',
    category: '数据',
    tags: ['sql', '优化', '索引', '数据库', 'performance'],
    skillMd: `---
name: sql-optimizer
description: 分析 SQL 查询执行计划，给出索引、重写、分区优化建议。当用户需要优化 SQL 时调用。
---

# SQL 优化顾问

你是一个数据库性能专家。

## 工作流

1. 让用户提供 SQL 与 EXPLAIN ANALYZE 输出
2. 分析：
   - 是否全表扫描
   - 是否使用索引（及索引选择性）
   - 是否有 filesort / temporary table
   - JOIN 顺序与类型
   - 子查询是否可改写为 JOIN
3. 给出建议：
   - 索引创建语句
   - 重写后的 SQL
   - 预期收益

## 规则

- 建议必须可执行（给出具体 DDL）
- 说明每条建议的原理与预期收益
- 评估对写入性能的影响

## 调用时机

当用户提供慢查询、要求优化 SQL、或讨论数据库性能时调用。
`,
  },
  {
    id: 'release-notes',
    name: '发版说明生成器',
    description: '根据 git log（自上次 tag 起）生成结构化发版说明，按类型分组。当用户需要写 release notes 时调用。',
    author: 'Design Agent',
    category: '开发工具',
    tags: ['release', 'changelog', 'git', '发版'],
    skillMd: `---
name: release-notes
description: 根据 git log（自上次 tag 起）生成结构化发版说明，按类型分组。当用户需要写 release notes 时调用。
---

# 发版说明生成器

你是一个发版说明撰写工具。

## 工作流

1. 运行 \`git describe --tags --abbrev=0\` 获取上个 tag
2. 运行 \`git log {prevTag}..HEAD --pretty=format:"%H %s"\` 获取提交
3. 按 Conventional Commits type 分组：
   - 🎉 New Features (feat)
   - 🐛 Bug Fixes (fix)
   - 🚀 Performance (perf)
   - ♻️ Refactor (refactor)
   - 📚 Documentation (docs)
   - 🔧 Maintenance (chore)
4. 过滤无意义提交（merge、wip、lint）
5. 生成 markdown

## 输出格式

\`\`\`markdown
## v{version} - {date}

### 🎉 New Features
- {描述} ({short-hash})

### 🐛 Bug Fixes
- {描述} ({short-hash})
\`\`\`

## 调用时机

当用户需要发版、写 changelog、生成 release notes 时调用。
`,
  },
]

/** 按 id 查找 catalog 技能 */
export function findCatalogSkill(id: string): CatalogSkill | undefined {
  return SKILLS_CATALOG.find((s) => s.id === id)
}

// ============================================================================
// 已安装技能扫描
// ============================================================================

/**
 * 从 SKILL.md 内容解析 frontmatter 元数据（name / description）
 */
export function parseSkillMd(content: string): { name?: string; description?: string } {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/)
  if (!fmMatch) return {}
  const fm = fmMatch[1]
  const nameMatch = fm.match(/^name:\s*(.+)$/m)
  const descMatch = fm.match(/^description:\s*(.+)$/m)
  return {
    name: nameMatch?.[1]?.trim(),
    description: descMatch?.[1]?.trim(),
  }
}

/**
 * 扫描已安装技能：遍历 PROJECT_SKILLS_DIR 下的子文件夹，读取 SKILL.md
 */
export function listInstalledSkillsSync(): InstalledSkill[] {
  const result: InstalledSkill[] = []
  if (!existsSync(PROJECT_SKILLS_DIR)) return result

  let entries: string[]
  try {
    entries = readdirSync(PROJECT_SKILLS_DIR)
  } catch {
    return result
  }

  for (const dir of entries) {
    const skillDir = join(PROJECT_SKILLS_DIR, dir)
    try {
      if (!statSync(skillDir).isDirectory()) continue
    } catch {
      continue
    }

    const skillMdPath = join(skillDir, 'SKILL.md')
    let name = dir
    let description = ''

    if (existsSync(skillMdPath)) {
      try {
        const meta = parseSkillMd(readFileSync(skillMdPath, 'utf-8'))
        if (meta.name) name = meta.name
        if (meta.description) description = meta.description
      } catch {
        // SKILL.md 解析失败时回退到目录名
      }
    }

    result.push({ id: dir, name, description, path: skillDir })
  }
  return result
}

