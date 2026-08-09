import { z } from 'zod'

export const DesignSkillInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  label: z.string().min(1),
  summary: z.string(),
  source: z.enum(['builtin', 'user']),
  version: z.string().min(1).optional(),
  examplePrompt: z.string().min(1).optional(),
  selectable: z.boolean(),
  isDefault: z.boolean(),
}).strict()
export type DesignSkillInfo = z.infer<typeof DesignSkillInfoSchema>

export const DesignSkillInfoListSchema = z.array(DesignSkillInfoSchema)
  .superRefine((skills, context) => {
    const defaults = skills.filter((skill) => skill.isDefault)
    if (defaults.length !== 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Expected exactly one default Design Skill, received ${defaults.length}`,
      })
    } else if (!defaults[0]!.selectable) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [skills.indexOf(defaults[0]!), 'selectable'],
        message: 'The default Design Skill must be selectable',
      })
    }
  })

const AppSettingsFields = {
  model: z.enum(['sonnet', 'haiku', 'opus']),
  apiBaseUrl: z.union([
    z.literal(''),
    z.string().url().max(2_048).refine((value) => {
      const protocol = new URL(value).protocol
      return protocol === 'http:' || protocol === 'https:'
    }, 'API base URL must use HTTP(S)'),
  ]),
  effortLevel: z.enum(['low', 'medium', 'high']),
  alwaysThinking: z.boolean(),
} as const

export const AppSettingsSchema = z.object({
  ...AppSettingsFields,
  apiTokenConfigured: z.boolean(),
}).strict()
export type AppSettings = z.infer<typeof AppSettingsSchema>

export const AppSettingsUpdateSchema = z.object({
  ...AppSettingsFields,
  apiToken: z.discriminatedUnion('action', [
    z.object({ action: z.literal('keep') }).strict(),
    z.object({
      action: z.literal('replace'),
      value: z.string().trim().min(1).max(16_384),
    }).strict(),
    z.object({ action: z.literal('clear') }).strict(),
  ]),
}).strict()
export type AppSettingsUpdate = z.infer<typeof AppSettingsUpdateSchema>
