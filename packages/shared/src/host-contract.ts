/**
 * Host Contract — 平台拥有的画布 / 落盘最小契约。
 *
 * Skill（内置或用户自定义）可自由改美学与流程，但产物必须满足本契约，
 * 否则画布预览与 session 恢复不可靠。详见 docs/host-contract.md。
 */
import { z } from 'zod'

export const HOST_CONTRACT_LIMITS = {
  slugCharacters: 64,
  pageIdCharacters: 128,
  pageTitleCharacters: 200,
  projectDisplayNameCharacters: 200,
  htmlSourceCharacters: 256,
  pagesPerProject: 500,
  projectAssets: 128,
} as const

/** 与 .design config.deviceType / canvas SSE 对齐 */
export const DesignDeviceTypeSchema = z.enum(['desktop', 'tablet', 'mobile', 'freeSize'])
export type DesignDeviceType = z.infer<typeof DesignDeviceTypeSchema>

/** 页面内容与 Host 设备外壳的所有权。 */
export const DesignPreviewFrameSchema = z.enum(['host', 'none'])
export type DesignPreviewFrame = z.infer<typeof DesignPreviewFrameSchema>

export const DesignPagePreviewSchema = z
  .object({
    deviceType: DesignDeviceTypeSchema.optional(),
    frame: DesignPreviewFrameSchema.optional(),
  })
  .strict()
export type DesignPagePreview = z.infer<typeof DesignPagePreviewSchema>

/** 页面节点：平台实际消费 id + htmlSrc（其余字段 skill 自由） */
export const DesignPageNodeHostSchema = z
  .object({
    id: z.string().min(1).max(HOST_CONTRACT_LIMITS.pageIdCharacters),
    type: z.literal('page'),
    title: z.string().max(HOST_CONTRACT_LIMITS.pageTitleCharacters).optional(),
    devMetadata: z
      .object({
        htmlSrc: z.string().min(1).max(HOST_CONTRACT_LIMITS.htmlSourceCharacters),
        preview: DesignPagePreviewSchema.optional(),
      })
      .passthrough(),
  })
  .passthrough()

export type DesignPageNodeHost = z.infer<typeof DesignPageNodeHostSchema>

/** .design 文件：平台最小子集（passthrough 保留 skill 扩展字段） */
export const DesignFileHostSchema = z
  .object({
    data: z.array(z.unknown()).min(1).max(HOST_CONTRACT_LIMITS.pagesPerProject),
    config: z
      .object({
        deviceType: DesignDeviceTypeSchema.optional(),
        projectName: z.string()
          .max(HOST_CONTRACT_LIMITS.projectDisplayNameCharacters)
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough()

export type DesignFileHost = z.infer<typeof DesignFileHostSchema>

/** kebab-case 项目 / 页面 slug */
export const KebabSlugSchema = z
  .string()
  .min(1)
  .max(HOST_CONTRACT_LIMITS.slugCharacters)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'expected kebab-case slug')

/** pageId 约定：page-{slug} */
export function pageIdFromSlug(slug: string): string {
  return slug.startsWith('page-') ? slug : `page-${slug}`
}

/** pages/{slug}.html → slug */
export function slugFromHtmlSrc(htmlSrc: string): string | null {
  const normalized = htmlSrc.replace(/^\.\//, '').replace(/\\/g, '/')
  const m = normalized.match(/(?:^|\/)pages\/([^/]+)\.html$/)
  if (!m) return null
  return m[1]
}

/** 软解析 .design JSON：非法则 null（调用方决定是否报错） */
export function parseDesignFileHost(raw: unknown): DesignFileHost | null {
  const parsed = DesignFileHostSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** 从 .design data[] 抽出合法 page 节点 */
export function extractHostPageNodes(design: DesignFileHost): DesignPageNodeHost[] {
  const pages: DesignPageNodeHost[] = []
  for (const node of design.data) {
    const p = DesignPageNodeHostSchema.safeParse(node)
    if (p.success) pages.push(p.data)
  }
  return pages
}
