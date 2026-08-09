import { z } from 'zod'

const PositiveInteger = z.coerce.number().int().positive()

export const AgentExecutionConfigSchema = z.object({
  maxTurns: PositiveInteger.default(40),
  apiTimeoutMs: PositiveInteger.default(5 * 60_000),
  canvasScanIntervalMs: PositiveInteger.default(15_000),
  maxCanvasHtmlBytes: PositiveInteger.default(2 * 1024 * 1024),
  maxCanvasHtmlTotalBytes: PositiveInteger.default(8 * 1024 * 1024),
  maxCanvasProjectFileBytes: PositiveInteger.default(16 * 1024 * 1024),
  maxCanvasProjectTotalBytes: PositiveInteger.default(64 * 1024 * 1024),
  maxCanvasProjectFiles: PositiveInteger.default(2_000),
  softStallTimeoutMs: PositiveInteger.default(2 * 60_000),
  statusEventIntervalMs: PositiveInteger.default(10_000),
  watchdogTimeoutMs: PositiveInteger.default(15 * 60_000),
  watchdogPollIntervalMs: PositiveInteger.default(60_000),
  cleanupGraceTimeoutMs: PositiveInteger.default(15_000),
  terminationTimeoutMs: PositiveInteger.default(15_000),
  toolFailureGuard: z.object({
    mode: z.enum(['off', 'observe', 'enforce']).default('enforce'),
    guideAt: PositiveInteger.default(2),
    denyAt: PositiveInteger.default(2),
    stopAt: PositiveInteger.default(5),
    maxTrackedOperations: PositiveInteger.default(128),
  }).default({
    mode: 'enforce',
    guideAt: 2,
    denyAt: 2,
    stopAt: 5,
    maxTrackedOperations: 128,
  }),
}).superRefine((config, context) => {
  if (config.softStallTimeoutMs >= config.watchdogTimeoutMs) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['softStallTimeoutMs'],
      message: 'softStallTimeoutMs must be lower than watchdogTimeoutMs',
    })
  }
  if (config.statusEventIntervalMs > config.softStallTimeoutMs) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['statusEventIntervalMs'],
      message: 'statusEventIntervalMs must not exceed softStallTimeoutMs',
    })
  }
  if (config.watchdogPollIntervalMs > config.watchdogTimeoutMs) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['watchdogPollIntervalMs'],
      message: 'watchdogPollIntervalMs must not exceed watchdogTimeoutMs',
    })
  }
  if (config.maxCanvasHtmlTotalBytes < config.maxCanvasHtmlBytes) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maxCanvasHtmlTotalBytes'],
      message: 'maxCanvasHtmlTotalBytes must not be lower than maxCanvasHtmlBytes',
    })
  }
  if (config.maxCanvasProjectTotalBytes < config.maxCanvasProjectFileBytes) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maxCanvasProjectTotalBytes'],
      message: 'maxCanvasProjectTotalBytes must not be lower than maxCanvasProjectFileBytes',
    })
  }
  if (config.toolFailureGuard.guideAt > config.toolFailureGuard.denyAt) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['toolFailureGuard', 'guideAt'],
      message: 'guideAt must not exceed denyAt',
    })
  }
  if (config.toolFailureGuard.denyAt >= config.toolFailureGuard.stopAt) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['toolFailureGuard', 'denyAt'],
      message: 'denyAt must be lower than stopAt',
    })
  }
})

export type AgentExecutionConfig = z.infer<typeof AgentExecutionConfigSchema>

export const DEFAULT_AGENT_EXECUTION_CONFIG = AgentExecutionConfigSchema.parse({})
