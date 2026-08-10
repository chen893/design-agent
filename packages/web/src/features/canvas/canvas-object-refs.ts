import type { CanvasObjectRef } from '@design-agent/shared'
import type { CanvasFrame, CanvasSection } from '../../types.js'

export function selectionObjectRefs(
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
  selectedFrameIds: ReadonlySet<string>,
  selectedSectionIds: ReadonlySet<string>,
): CanvasObjectRef[] {
  return [
    ...frames.filter((frame) => (
      selectedFrameIds.has(frame.frameId)
      && (!frame.sectionId || !selectedSectionIds.has(frame.sectionId))
    )).map(frameObjectRef),
    ...sections.filter((section) => selectedSectionIds.has(section.sectionId)).map(sectionObjectRef),
  ]
}

export function frameObjectRef(
  frame: CanvasFrame,
): Extract<CanvasObjectRef, { kind: 'frame' }> {
  return { kind: 'frame', id: frame.frameId, updatedAt: frame.updatedAt }
}

export function sectionObjectRef(
  section: CanvasSection,
): Extract<CanvasObjectRef, { kind: 'section' }> {
  return { kind: 'section', id: section.sectionId, updatedAt: section.updatedAt }
}
