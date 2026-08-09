import { z } from 'zod'
import { DesignDeviceTypeSchema, DesignPreviewFrameSchema } from './host-contract.js'
import { RUNTIME_PROTOCOL_LIMITS } from './runtime-limits.js'

const SHA256_HEX_RE = /^[a-f0-9]{64}$/

export const CanvasSnapshotRevisionSchema = z.string().regex(SHA256_HEX_RE)
export type CanvasSnapshotRevision = z.infer<typeof CanvasSnapshotRevisionSchema>

export const CanvasFrameRefSchema = z.object({
  frameId: z.string().uuid(),
  snapshotRevision: CanvasSnapshotRevisionSchema,
}).strict()
export type CanvasFrameRef = z.infer<typeof CanvasFrameRefSchema>

export const CanvasSectionRefSchema = z.object({
  sectionId: z.string().uuid(),
  members: z.array(CanvasFrameRefSchema)
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasAttachments),
}).strict()
export type CanvasSectionRef = z.infer<typeof CanvasSectionRefSchema>

const CanvasFrameSnapshotAttachmentSchema = z.object({
  kind: z.literal('canvas_frame'),
  frameId: z.string().uuid(),
  snapshotRevision: CanvasSnapshotRevisionSchema,
  sectionId: z.string().uuid().optional(),
}).strict()

const CanvasFramePendingAttachmentSchema = z.object({
  kind: z.literal('canvas_frame'),
  frameId: z.string().uuid(),
  producingGenerationId: z.string().uuid(),
  sectionId: z.string().uuid().optional(),
}).strict()

export const CanvasFrameAttachmentSchema = z.union([
  CanvasFrameSnapshotAttachmentSchema,
  CanvasFramePendingAttachmentSchema,
])
export type CanvasFrameAttachment = z.infer<typeof CanvasFrameAttachmentSchema>

export const CanvasSectionAttachmentSchema = CanvasSectionRefSchema.extend({
  kind: z.literal('canvas_section'),
}).strict()
export type CanvasSectionAttachment = z.infer<typeof CanvasSectionAttachmentSchema>

export const CanvasAttachmentSchema = z.union([
  CanvasFrameAttachmentSchema,
  CanvasSectionAttachmentSchema,
])
export type CanvasAttachment = z.infer<typeof CanvasAttachmentSchema>

export const CanvasAttachmentListSchema = z.array(CanvasAttachmentSchema)
  .max(RUNTIME_PROTOCOL_LIMITS.canvasAttachments)

const CanvasIntentKeySchema = z.string()
  .trim()
  .min(1)
  .max(RUNTIME_PROTOCOL_LIMITS.canvasIntentKeyCharacters)

export const CanvasGenerationOutputSchema = z.object({
  key: CanvasIntentKeySchema.describe('Unique key for this output within the current declaration'),
  basedOn: CanvasFrameRefSchema.optional().describe(
    'Source Frame snapshot to fork when this output is a modification; omit for a new page',
  ),
  logicalPageId: z.string()
    .trim()
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasLogicalPageIdCharacters)
    .describe(
      'Stable business-page identity; for a basedOn output use the source Frame logicalPageId exactly',
    ),
  title: z.string().trim().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters),
  groupKey: CanvasIntentKeySchema.optional().describe(
    'Key of a group declared in the top-level groups array',
  ),
  deviceType: DesignDeviceTypeSchema.optional(),
  previewFrame: DesignPreviewFrameSchema.optional(),
}).strict()
export type CanvasGenerationOutput = z.infer<typeof CanvasGenerationOutputSchema>

export const CanvasGenerationGroupSchema = z.object({
  key: CanvasIntentKeySchema.describe(
    'Unique group key referenced by member outputs through groupKey',
  ),
  title: z.string()
    .trim()
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters)
    .optional()
    .describe('Required when creating a new Section; omit when targetSectionId is set'),
  basedOnSection: CanvasSectionRefSchema.optional().describe(
    'Source Section snapshot when duplicating every member into a new Section',
  ),
  targetSectionId: z.string().uuid().optional().describe(
    'Existing Section that should receive these new outputs without moving its current members; '
      + 'do not combine with basedOnSection',
  ),
}).strict()
export type CanvasGenerationGroup = z.infer<typeof CanvasGenerationGroupSchema>

export const CanvasGenerationIntentSchema = z.object({
  references: z.array(CanvasFrameRefSchema)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasAttachments),
  outputs: z.array(CanvasGenerationOutputSchema)
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasIntentOutputs),
  groups: z.array(CanvasGenerationGroupSchema)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasIntentGroups)
    .optional(),
}).strict()
export type CanvasGenerationIntent = z.infer<typeof CanvasGenerationIntentSchema>

const CanvasFrameBaseSchema = z.object({
  frameId: z.string().uuid(),
  sessionId: z.string().uuid(),
  projectId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasProjectIdCharacters),
  logicalPageId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasLogicalPageIdCharacters),
  sectionId: z.string().uuid().optional(),
  parentFrameId: z.string().uuid().optional(),
  generationId: z.string().uuid().optional(),
  baseSnapshotRevision: CanvasSnapshotRevisionSchema.optional(),
  title: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters),
  path: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters).optional(),
  deviceType: DesignDeviceTypeSchema.optional(),
  previewFrame: DesignPreviewFrameSchema.optional(),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().finite(),
  height: z.number().positive().finite(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
})

export const CanvasFrameGeneratingSchema = CanvasFrameBaseSchema.extend({
  status: z.literal('generating'),
  baseContentUrl: z.string().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasContentUrlCharacters)
    .optional(),
}).strict()

export const CanvasFrameDoneSchema = CanvasFrameBaseSchema.extend({
  status: z.literal('done'),
  path: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters),
  snapshotRevision: CanvasSnapshotRevisionSchema,
  contentUrl: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasContentUrlCharacters),
}).strict()

export const CanvasFrameIncompleteSchema = CanvasFrameBaseSchema.extend({
  status: z.literal('incomplete'),
  checkpointRevision: CanvasSnapshotRevisionSchema.optional(),
  contentUrl: z.string().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasContentUrlCharacters)
    .optional(),
}).strict()

export const CanvasFrameErrorSchema = CanvasFrameBaseSchema.extend({
  status: z.literal('error'),
  error: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasErrorCharacters),
}).strict()

export const CanvasFrameArchivedSchema = CanvasFrameBaseSchema.extend({
  status: z.literal('archived'),
  snapshotRevision: CanvasSnapshotRevisionSchema.optional(),
  contentUrl: z.string().min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasContentUrlCharacters)
    .optional(),
}).strict()

export const CanvasFrameSchema = z.discriminatedUnion('status', [
  CanvasFrameGeneratingSchema,
  CanvasFrameDoneSchema,
  CanvasFrameIncompleteSchema,
  CanvasFrameErrorSchema,
  CanvasFrameArchivedSchema,
])
export type CanvasFrame = z.infer<typeof CanvasFrameSchema>

export const CanvasSectionSchema = z.object({
  sectionId: z.string().uuid(),
  sessionId: z.string().uuid(),
  title: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().finite(),
  height: z.number().positive().finite(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict()
export type CanvasSection = z.infer<typeof CanvasSectionSchema>

export const CanvasFrameObjectRefSchema = z.object({
  kind: z.literal('frame'),
  id: z.string().uuid(),
  updatedAt: z.number().int().nonnegative(),
}).strict()
export type CanvasFrameObjectRef = z.infer<typeof CanvasFrameObjectRefSchema>

export const CanvasSectionObjectRefSchema = z.object({
  kind: z.literal('section'),
  id: z.string().uuid(),
  updatedAt: z.number().int().nonnegative(),
}).strict()
export type CanvasSectionObjectRef = z.infer<typeof CanvasSectionObjectRefSchema>

export const CanvasObjectRefSchema = z.discriminatedUnion('kind', [
  CanvasFrameObjectRefSchema,
  CanvasSectionObjectRefSchema,
])
export type CanvasObjectRef = z.infer<typeof CanvasObjectRefSchema>

export const CanvasObjectPositionSchema = z.discriminatedUnion('kind', [
  CanvasFrameObjectRefSchema.extend({
    x: z.number().finite(),
    y: z.number().finite(),
  }).strict(),
  CanvasSectionObjectRefSchema.extend({
    x: z.number().finite(),
    y: z.number().finite(),
  }).strict(),
])
export type CanvasObjectPosition = z.infer<typeof CanvasObjectPositionSchema>

const CanvasObjectRefListSchema = z.array(CanvasObjectRefSchema)
  .min(1)
  .max(RUNTIME_PROTOCOL_LIMITS.canvasAttachments)

export const CanvasMutationCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('move'),
    objects: z.array(CanvasObjectPositionSchema)
      .min(1)
      .max(RUNTIME_PROTOCOL_LIMITS.canvasAttachments),
  }).strict(),
  z.object({
    type: z.literal('duplicate'),
    objects: CanvasObjectRefListSchema,
  }).strict(),
  z.object({
    type: z.literal('archive'),
    objects: CanvasObjectRefListSchema,
  }).strict(),
  z.object({
    type: z.literal('group'),
    frames: z.array(CanvasFrameObjectRefSchema)
      .min(2)
      .max(RUNTIME_PROTOCOL_LIMITS.canvasAttachments),
    title: z.string().trim().min(1)
      .max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters)
      .optional(),
  }).strict(),
  z.object({
    type: z.literal('ungroup'),
    sections: z.array(CanvasSectionObjectRefSchema)
      .min(1)
      .max(RUNTIME_PROTOCOL_LIMITS.canvasAttachments),
  }).strict(),
  z.object({
    type: z.literal('rename_section'),
    section: CanvasSectionObjectRefSchema,
    title: z.string().trim().min(1)
      .max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters),
  }).strict(),
])
export type CanvasMutationCommand = z.infer<typeof CanvasMutationCommandSchema>

export const CanvasMutationRequestSchema = z.object({
  requestId: z.string().uuid(),
  command: CanvasMutationCommandSchema,
}).strict()
export type CanvasMutationRequest = z.infer<typeof CanvasMutationRequestSchema>

export const CanvasHistoryRequestSchema = z.object({
  requestId: z.string().uuid(),
  action: z.enum(['undo', 'redo']),
}).strict()
export type CanvasHistoryRequest = z.infer<typeof CanvasHistoryRequestSchema>

export const CanvasOperationResultSchema = z.object({
  ok: z.literal(true),
  operationId: z.string().uuid(),
  frameIds: z.array(z.string().uuid()),
  sectionIds: z.array(z.string().uuid()),
  canUndo: z.boolean(),
  canRedo: z.boolean(),
}).strict()
export type CanvasOperationResult = z.infer<typeof CanvasOperationResultSchema>

export const CanvasHistoryStateSchema = z.object({
  canUndo: z.boolean(),
  canRedo: z.boolean(),
}).strict()
export type CanvasHistoryState = z.infer<typeof CanvasHistoryStateSchema>

export const CanvasGenerationStateSchema = z.enum([
  'planning',
  'awaiting_confirmation',
  'accepted',
  'generating',
  'publishing',
  'succeeded',
  'failed',
  'interrupted',
  'blocked',
])
export type CanvasGenerationState = z.infer<typeof CanvasGenerationStateSchema>

export const CanvasGenerationTargetSchema = z.object({
  outputKey: CanvasIntentKeySchema,
  frameId: z.string().uuid(),
  projectId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasProjectIdCharacters),
  path: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters),
  basedOnFrameId: z.string().uuid().optional(),
  sectionId: z.string().uuid().optional(),
}).strict()
export type CanvasGenerationTarget = z.infer<typeof CanvasGenerationTargetSchema>

export const CanvasGenerationBatchSchema = z.object({
  generationId: z.string().uuid(),
  sessionId: z.string().uuid(),
  turnId: z.string().uuid(),
  canvasRevision: CanvasSnapshotRevisionSchema,
  state: CanvasGenerationStateSchema,
  attachments: CanvasAttachmentListSchema,
  intent: CanvasGenerationIntentSchema.optional(),
  intentDigest: CanvasSnapshotRevisionSchema.optional(),
  targets: z.array(CanvasGenerationTargetSchema)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasIntentOutputs)
    .optional(),
  createdAt: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative().optional(),
}).strict()
export type CanvasGenerationBatch = z.infer<typeof CanvasGenerationBatchSchema>

export const CanvasGenerationManifestSchema = z.object({
  generationId: z.string().uuid(),
  targets: z.array(CanvasGenerationTargetSchema)
    .min(1)
    .max(RUNTIME_PROTOCOL_LIMITS.canvasIntentOutputs),
}).strict()
export type CanvasGenerationManifest = z.infer<typeof CanvasGenerationManifestSchema>

export const CanvasGenerationDeclarationResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('accepted'),
    manifest: CanvasGenerationManifestSchema,
  }).strict(),
  z.object({
    status: z.literal('confirmation_required'),
    reason: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.failureMessageCharacters),
  }).strict(),
  z.object({
    status: z.literal('rejected'),
    reason: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.failureMessageCharacters),
  }).strict(),
])
export type CanvasGenerationDeclarationResult = z.infer<
  typeof CanvasGenerationDeclarationResultSchema
>
