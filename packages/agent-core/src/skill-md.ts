import { z } from 'zod'
import { parse } from 'yaml'
import { HOST_CONTRACT_LIMITS } from '@design-agent/shared'

function isPortableRelativePath(value: string): boolean {
  return !value.startsWith('/')
    && !value.includes('\\')
    && value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

export function expectedProjectAssetHref(path: string): string {
  return `../${path}`
}

export const ProjectAssetSchema = z.object({
  source: z.string().trim().min(1),
  path: z.string().trim().min(1),
  href: z.string().trim().min(1),
}).strict().superRefine((asset, context) => {
  if (!isPortableRelativePath(asset.source) || !asset.source.startsWith('project-assets/')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['source'],
      message: 'source must be a portable path under project-assets/',
    })
  }
  if (!isPortableRelativePath(asset.path) || !asset.path.startsWith('assets/')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['path'],
      message: 'path must be a portable path under assets/',
    })
  }
  if (asset.href !== expectedProjectAssetHref(asset.path)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['href'],
      message: `href must equal ${expectedProjectAssetHref(asset.path)}`,
    })
  }
})

const SkillFrontmatterSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1).optional(),
  'project-assets': z.array(ProjectAssetSchema)
    .max(HOST_CONTRACT_LIMITS.projectAssets)
    .optional(),
}).passthrough()

export type SkillProjectAsset = z.infer<typeof ProjectAssetSchema>

export interface SkillMetadata {
  name?: string
  description?: string
  projectAssets: SkillProjectAsset[]
}

export function parseSkillMd(content: string): SkillMetadata {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) return { projectAssets: [] }

  const parsed = SkillFrontmatterSchema.parse(parse(match[1]!))
  return {
    name: parsed.name,
    description: parsed.description,
    projectAssets: parsed['project-assets'] ?? [],
  }
}
