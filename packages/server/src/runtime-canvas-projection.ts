import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  CanvasProjectRevisionSchema,
  type AgentEvent,
  type CanvasAttachment,
  type CanvasFrame,
  type CanvasGenerationIntent,
  type TurnIntent,
} from '@design-agent/shared'

export type CanvasEvent = Extract<
  AgentEvent,
  { type: 'canvas.page_generating' | 'canvas.page_generated' }
>

export function canvasAttachmentsForIntent(intent: TurnIntent): CanvasAttachment[] {
  if (intent.type === 'prompt') {
    return intent.task.kind === 'design' ? intent.task.canvasAttachments ?? [] : []
  }
  return intent.type === 'steer' ? intent.canvasAttachments ?? [] : []
}

export function canvasIntentDigest(intent: CanvasGenerationIntent): string {
  return createHash('sha256').update(JSON.stringify(intent)).digest('hex')
}

export function normalizeCanvasEvent(event: CanvasEvent): CanvasEvent {
  if (event.type === 'canvas.page_generating') {
    return event.data.path
      ? { ...event, data: { ...event.data, path: assertWorkspaceRelativePath(event.data.path) } }
      : event
  }
  const path = assertWorkspaceRelativePath(event.data.path)
  CanvasProjectRevisionSchema.parse(event.data.revision)
  return { ...event, data: { ...event.data, path } }
}

export function canvasFrameContentUrl(
  sessionId: string,
  frameId: string,
  path: string,
  revision: string,
): string {
  const [, ...projectRelativeParts] = path.split('/')
  if (projectRelativeParts.length === 0) {
    throw new Error('Canvas path must include a project-relative file')
  }
  const encodedPath = projectRelativeParts.map(encodeURIComponent).join('/')
  return `/api/sessions/${encodeURIComponent(sessionId)}`
    + `/canvas/frames/${encodeURIComponent(frameId)}`
    + `/snapshots/${encodeURIComponent(revision)}/content/${encodedPath}`
}

export function assertWorkspaceRelativePath(value: string): string {
  const normalized = value.replace(/^\.\//, '')
  if (
    !normalized
    || normalized.startsWith('/')
    || normalized.includes('\\')
    || normalized.includes('\0')
    || normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Canvas path must be relative to the session workspace: ${value}`)
  }
  return normalized
}

export function sameCanvasFrameProjection(left: CanvasFrame, right: CanvasFrame): boolean {
  const { updatedAt: _leftUpdatedAt, ...leftProjection } = left
  const { updatedAt: _rightUpdatedAt, ...rightProjection } = right
  return isDeepStrictEqual(leftProjection, rightProjection)
}

export function canvasFrameBase(frame: CanvasFrame) {
  return {
    frameId: frame.frameId,
    sessionId: frame.sessionId,
    projectId: frame.projectId,
    logicalPageId: frame.logicalPageId,
    ...(frame.sectionId ? { sectionId: frame.sectionId } : {}),
    ...(frame.parentFrameId ? { parentFrameId: frame.parentFrameId } : {}),
    ...(frame.generationId ? { generationId: frame.generationId } : {}),
    ...(frame.baseSnapshotRevision
      ? { baseSnapshotRevision: frame.baseSnapshotRevision }
      : {}),
    title: frame.title,
    ...(frame.path ? { path: frame.path } : {}),
    ...(frame.deviceType ? { deviceType: frame.deviceType } : {}),
    ...(frame.previewFrame ? { previewFrame: frame.previewFrame } : {}),
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height,
    createdAt: frame.createdAt,
    updatedAt: frame.updatedAt,
  }
}
