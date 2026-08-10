import type { CanvasSelectionItem } from '../features/chat/Workspace.js'
import type { CanvasAttachment, CanvasFrame, CanvasSection } from '../types.js'

export function selectedCanvasAttachments(
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
  selectedFrameIds: ReadonlySet<string>,
  selectedSectionIds: ReadonlySet<string>,
): CanvasAttachment[] {
  const framesBySection = indexAvailableFramesBySection(frames)
  const sectionAttachments = sections.flatMap((section): CanvasAttachment[] => {
    if (!selectedSectionIds.has(section.sectionId)) return []
    const members = framesBySection.get(section.sectionId) ?? []
    const doneMembers = members.filter(
      (frame): frame is Extract<CanvasFrame, { status: 'done' }> => frame.status === 'done',
    )
    if (members.length === 0 || doneMembers.length !== members.length) return []
    return [{
      kind: 'canvas_section',
      sectionId: section.sectionId,
      members: doneMembers.map((frame) => ({
        frameId: frame.frameId,
        snapshotRevision: frame.snapshotRevision,
      })),
    }]
  })
  const frameAttachments = frames.flatMap((frame): CanvasAttachment[] => {
    if (!selectedFrameIds.has(frame.frameId)) return []
    if (frame.sectionId && selectedSectionIds.has(frame.sectionId)) return []
    if (frame.status === 'done') {
      return [{
        kind: 'canvas_frame',
        frameId: frame.frameId,
        snapshotRevision: frame.snapshotRevision,
        ...(frame.sectionId ? { sectionId: frame.sectionId } : {}),
      }]
    }
    if (frame.generationId && frame.status === 'generating') {
      return [{
        kind: 'canvas_frame',
        frameId: frame.frameId,
        producingGenerationId: frame.generationId,
        ...(frame.sectionId ? { sectionId: frame.sectionId } : {}),
      }]
    }
    return []
  })
  return [...sectionAttachments, ...frameAttachments]
}

export function canvasSelectionItems(
  attachments: readonly CanvasAttachment[],
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
): CanvasSelectionItem[] {
  const frameTitles = new Map(frames.map((frame) => [frame.frameId, frame.title]))
  const sectionTitles = new Map(sections.map((section) => [section.sectionId, section.title]))
  return attachments.map((attachment) => attachment.kind === 'canvas_section'
    ? {
        kind: 'section',
        id: attachment.sectionId,
        title: sectionTitles.get(attachment.sectionId) ?? 'Section',
      }
    : {
        kind: 'frame',
        id: attachment.frameId,
        title: frameTitles.get(attachment.frameId) ?? 'Frame',
      })
}

function indexAvailableFramesBySection(
  frames: readonly CanvasFrame[],
): Map<string, CanvasFrame[]> {
  const framesBySection = new Map<string, CanvasFrame[]>()
  for (const frame of frames) {
    if (!frame.sectionId || frame.status === 'archived') continue
    const members = framesBySection.get(frame.sectionId) ?? []
    members.push(frame)
    framesBySection.set(frame.sectionId, members)
  }
  return framesBySection
}
