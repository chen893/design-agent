import { z } from 'zod'
import { RUNTIME_PROTOCOL_LIMITS } from './runtime-limits.js'
import { CanvasProjectRevisionSchema } from './sse.js'

export const PREVIEW_NAVIGATION_MESSAGE_TYPE = 'design-agent.preview-navigation' as const
export const PREVIEW_NAVIGATION_ACK_TYPE = 'design-agent.preview-navigation-ack' as const
export const PREVIEW_NAVIGATION_ACK_TIMEOUT_MS = 250

export const PreviewNavigationMessageSchema = z.object({
  type: z.literal(PREVIEW_NAVIGATION_MESSAGE_TYPE),
  requestId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.requestIdCharacters),
  frameId: z.string().uuid(),
  revision: CanvasProjectRevisionSchema,
  href: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasContentUrlCharacters),
}).strict()

export type PreviewNavigationMessage = z.infer<typeof PreviewNavigationMessageSchema>

export const PreviewNavigationAckSchema = z.object({
  type: z.literal(PREVIEW_NAVIGATION_ACK_TYPE),
  requestId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.requestIdCharacters),
  handled: z.boolean(),
}).strict()

export type PreviewNavigationAck = z.infer<typeof PreviewNavigationAckSchema>
