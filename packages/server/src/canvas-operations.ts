import {
  CANVAS_LAYOUT,
  type CanvasFrame,
  type CanvasFrameObjectRef,
  type CanvasMutationCommand,
  type CanvasObjectRef,
  type CanvasSection,
  type CanvasSectionObjectRef,
} from '@design-agent/shared'

export interface CanvasProjectionPatch {
  frames: Array<{ id: string; value: CanvasFrame | null }>
  sections: Array<{ id: string; value: CanvasSection | null }>
}

export interface PlannedCanvasOperation {
  before: CanvasProjectionPatch
  after: CanvasProjectionPatch
  frameIds: string[]
  sectionIds: string[]
}

export class CanvasOperationConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CanvasOperationConflictError'
  }
}

export function planCanvasOperation(input: {
  sessionId: string
  command: CanvasMutationCommand
  frames: readonly CanvasFrame[]
  sections: readonly CanvasSection[]
  now: number
  createId: () => string
  contentUrlFor: (frameId: string, path: string, revision: string) => string
}): PlannedCanvasOperation {
  const frames = new Map(input.frames.map((frame) => [frame.frameId, frame]))
  const sections = new Map(input.sections.map((section) => [section.sectionId, section]))
  const touchedFrames = new Set<string>()
  const touchedSections = new Set<string>()
  const originalFrames = new Map(frames)
  const originalSections = new Map(sections)

  const setFrame = (frameId: string, frame: CanvasFrame | null) => {
    touchedFrames.add(frameId)
    if (frame) frames.set(frameId, frame)
    else frames.delete(frameId)
  }
  const setSection = (sectionId: string, section: CanvasSection | null) => {
    touchedSections.add(sectionId)
    if (section) sections.set(sectionId, section)
    else sections.delete(sectionId)
  }

  const frameFor = (ref: CanvasFrameObjectRef): CanvasFrame => {
    const frame = frames.get(ref.id)
    if (!frame || frame.sessionId !== input.sessionId || frame.status === 'archived') {
      throw new CanvasOperationConflictError('Frame 不存在或已移出画布')
    }
    assertVersion(frame.updatedAt, ref.updatedAt, 'Frame')
    return frame
  }
  const sectionFor = (ref: CanvasSectionObjectRef): CanvasSection => {
    const section = sections.get(ref.id)
    if (!section || section.sessionId !== input.sessionId) {
      throw new CanvasOperationConflictError('分组不存在')
    }
    assertVersion(section.updatedAt, ref.updatedAt, '分组')
    return section
  }

  let resultFrameIds: string[] = []
  let resultSectionIds: string[] = []

  if (input.command.type === 'move') {
    const refs = uniqueObjects(input.command.objects)
    assertNoSelectedSectionMembers(refs, frames)
    const movedFrameIds = new Set<string>()
    const affectedSectionIds = new Set<string>()
    for (const object of refs) {
      if (object.kind === 'frame') {
        const frame = frameFor(object)
        setFrame(frame.frameId, { ...frame, x: object.x, y: object.y, updatedAt: input.now })
        movedFrameIds.add(frame.frameId)
        if (frame.sectionId) affectedSectionIds.add(frame.sectionId)
        continue
      }

      const section = sectionFor(object)
      const dx = object.x - section.x
      const dy = object.y - section.y
      setSection(section.sectionId, {
        ...section,
        x: object.x,
        y: object.y,
        updatedAt: input.now,
      })
      for (const frame of frames.values()) {
        if (frame.sectionId !== section.sectionId || frame.status === 'archived') continue
        setFrame(frame.frameId, {
          ...frame,
          x: frame.x + dx,
          y: frame.y + dy,
          updatedAt: input.now,
        })
        movedFrameIds.add(frame.frameId)
      }
    }
    for (const sectionId of affectedSectionIds) {
      if (refs.some((ref) => ref.kind === 'section' && ref.id === sectionId)) continue
      resizeSection(sectionId, frames, sections, input.now, setSection)
    }
    resultFrameIds = [...movedFrameIds]
    resultSectionIds = refs.filter((ref) => ref.kind === 'section').map((ref) => ref.id)
  }

  if (input.command.type === 'duplicate') {
    const refs = uniqueObjects(input.command.objects)
    const selectedSectionIds = new Set(
      refs.filter((ref) => ref.kind === 'section').map((ref) => ref.id),
    )
    for (const ref of refs) {
      if (ref.kind !== 'section') continue
      const sourceSection = sectionFor(ref)
      const sourceMembers = [...frames.values()].filter((frame) => (
        frame.sectionId === sourceSection.sectionId && frame.status !== 'archived'
      ))
      if (sourceMembers.length === 0) {
        throw new CanvasOperationConflictError('空分组无法复制')
      }
      const sectionId = input.createId()
      const copiedMembers = sourceMembers.map((source) => cloneDoneFrame({
        source,
        frameId: input.createId(),
        sectionId,
        offset: CANVAS_LAYOUT.duplicateOffset,
        now: input.now,
        contentUrlFor: input.contentUrlFor,
      }))
      const copiedSection: CanvasSection = {
        ...sourceSection,
        sectionId,
        title: copyTitle(sourceSection.title),
        x: sourceSection.x + CANVAS_LAYOUT.duplicateOffset,
        y: sourceSection.y + CANVAS_LAYOUT.duplicateOffset,
        createdAt: input.now,
        updatedAt: input.now,
      }
      setSection(sectionId, copiedSection)
      for (const frame of copiedMembers) setFrame(frame.frameId, frame)
      resultSectionIds.push(sectionId)
      resultFrameIds.push(...copiedMembers.map((frame) => frame.frameId))
    }
    for (const ref of refs) {
      if (ref.kind !== 'frame') continue
      const source = frameFor(ref)
      if (source.sectionId && selectedSectionIds.has(source.sectionId)) continue
      const frameId = input.createId()
      const copy = cloneDoneFrame({
        source,
        frameId,
        offset: CANVAS_LAYOUT.duplicateOffset,
        now: input.now,
        contentUrlFor: input.contentUrlFor,
      })
      setFrame(frameId, copy)
      resultFrameIds.push(frameId)
    }
  }

  if (input.command.type === 'archive') {
    const refs = uniqueObjects(input.command.objects)
    const archivedFrameIds = new Set<string>()
    const removedSectionIds = new Set<string>()
    for (const ref of refs) {
      if (ref.kind !== 'section') continue
      const section = sectionFor(ref)
      removedSectionIds.add(section.sectionId)
      setSection(section.sectionId, null)
      for (const frame of frames.values()) {
        if (frame.sectionId !== section.sectionId || frame.status === 'archived') continue
        assertArchivable(frame)
        setFrame(frame.frameId, archiveFrame(frame, input.now))
        archivedFrameIds.add(frame.frameId)
      }
    }
    const affectedSectionIds = new Set<string>()
    for (const ref of refs) {
      if (ref.kind !== 'frame') continue
      const frame = frameFor(ref)
      if (archivedFrameIds.has(frame.frameId)) continue
      assertArchivable(frame)
      setFrame(frame.frameId, archiveFrame(frame, input.now))
      archivedFrameIds.add(frame.frameId)
      if (frame.sectionId && !removedSectionIds.has(frame.sectionId)) {
        affectedSectionIds.add(frame.sectionId)
      }
    }
    for (const sectionId of affectedSectionIds) {
      resizeSection(sectionId, frames, sections, input.now, setSection)
    }
    resultFrameIds = [...archivedFrameIds]
    resultSectionIds = [...removedSectionIds]
  }

  if (input.command.type === 'group') {
    const selected = uniqueFrameRefs(input.command.frames).map(frameFor)
    const oldSectionIds = new Set(selected.flatMap((frame) => frame.sectionId ? [frame.sectionId] : []))
    const sectionId = input.createId()
    for (const frame of selected) {
      setFrame(frame.frameId, { ...frame, sectionId, updatedAt: input.now })
    }
    for (const oldSectionId of oldSectionIds) {
      resizeSection(oldSectionId, frames, sections, input.now, setSection)
    }
    const section = sectionAroundFrames({
      sectionId,
      sessionId: input.sessionId,
      title: input.command.title ?? nextGroupTitle(sections.values()),
      frames: selected.map((frame) => frames.get(frame.frameId)!),
      now: input.now,
    })
    setSection(sectionId, section)
    resultFrameIds = selected.map((frame) => frame.frameId)
    resultSectionIds = [sectionId]
  }

  if (input.command.type === 'ungroup') {
    const selected = uniqueSectionRefs(input.command.sections).map(sectionFor)
    for (const section of selected) {
      for (const frame of frames.values()) {
        if (frame.sectionId !== section.sectionId || frame.status === 'archived') continue
        setFrame(frame.frameId, withoutSection(frame, input.now))
        resultFrameIds.push(frame.frameId)
      }
      setSection(section.sectionId, null)
      resultSectionIds.push(section.sectionId)
    }
  }

  if (input.command.type === 'rename_section') {
    const section = sectionFor(input.command.section)
    setSection(section.sectionId, {
      ...section,
      title: input.command.title,
      updatedAt: input.now,
    })
    resultSectionIds = [section.sectionId]
  }

  return {
    before: projectionPatch(touchedFrames, touchedSections, originalFrames, originalSections),
    after: projectionPatch(touchedFrames, touchedSections, frames, sections),
    frameIds: resultFrameIds,
    sectionIds: resultSectionIds,
  }
}

function uniqueObjects<T extends CanvasObjectRef>(objects: readonly T[]): T[] {
  const seen = new Set<string>()
  return objects.map((object) => {
    const key = `${object.kind}:${object.id}`
    if (seen.has(key)) throw new CanvasOperationConflictError('Canvas 操作包含重复对象')
    seen.add(key)
    return object
  })
}

function uniqueFrameRefs(refs: readonly CanvasFrameObjectRef[]): CanvasFrameObjectRef[] {
  return uniqueObjects(refs)
}

function assertNoSelectedSectionMembers(
  refs: readonly CanvasObjectRef[],
  frames: ReadonlyMap<string, CanvasFrame>,
): void {
  const selectedSectionIds = new Set(
    refs.filter((ref) => ref.kind === 'section').map((ref) => ref.id),
  )
  const containsSelectedMember = refs.some((ref) => (
    ref.kind === 'frame'
    && Boolean(frames.get(ref.id)?.sectionId)
    && selectedSectionIds.has(frames.get(ref.id)!.sectionId!)
  ))
  if (containsSelectedMember) {
    throw new CanvasOperationConflictError('移动分组时不能重复指定其成员 Frame')
  }
}

function uniqueSectionRefs(refs: readonly CanvasSectionObjectRef[]): CanvasSectionObjectRef[] {
  return uniqueObjects(refs)
}

function assertVersion(actual: number, expected: number, label: string): void {
  if (actual !== expected) {
    throw new CanvasOperationConflictError(`${label} 已被其他操作更新，请重试`)
  }
}

function cloneDoneFrame(input: {
  source: CanvasFrame
  frameId: string
  sectionId?: string
  offset: number
  now: number
  contentUrlFor: (frameId: string, path: string, revision: string) => string
}): CanvasFrame {
  if (input.source.status !== 'done') {
    throw new CanvasOperationConflictError('只能复制已完成的 Frame')
  }
  return {
    ...frameIdentity(input.source),
    frameId: input.frameId,
    parentFrameId: input.source.frameId,
    baseSnapshotRevision: input.source.snapshotRevision,
    title: copyTitle(input.source.title),
    x: input.source.x + input.offset,
    y: input.source.y + input.offset,
    ...(input.sectionId ? { sectionId: input.sectionId } : {}),
    status: 'done',
    path: input.source.path,
    snapshotRevision: input.source.snapshotRevision,
    contentUrl: input.contentUrlFor(
      input.frameId,
      input.source.path,
      input.source.snapshotRevision,
    ),
    createdAt: input.now,
    updatedAt: input.now,
  }
}

function frameIdentity(frame: CanvasFrame) {
  return {
    sessionId: frame.sessionId,
    projectId: frame.projectId,
    logicalPageId: frame.logicalPageId,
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

function archiveFrame(frame: CanvasFrame, now: number): CanvasFrame {
  return {
    ...frameIdentity(frame),
    frameId: frame.frameId,
    ...(frame.sectionId ? { sectionId: frame.sectionId } : {}),
    ...(frame.parentFrameId ? { parentFrameId: frame.parentFrameId } : {}),
    ...(frame.generationId ? { generationId: frame.generationId } : {}),
    ...(frame.baseSnapshotRevision ? { baseSnapshotRevision: frame.baseSnapshotRevision } : {}),
    status: 'archived',
    ...('snapshotRevision' in frame && frame.snapshotRevision
      ? { snapshotRevision: frame.snapshotRevision }
      : {}),
    ...('contentUrl' in frame && frame.contentUrl ? { contentUrl: frame.contentUrl } : {}),
    updatedAt: now,
  }
}

function assertArchivable(frame: CanvasFrame): void {
  if (frame.status === 'generating') {
    throw new CanvasOperationConflictError('生成中的 Frame 完成或停止后才能删除')
  }
}

function withoutSection(frame: CanvasFrame, now: number): CanvasFrame {
  const { sectionId: _sectionId, ...rest } = frame
  return { ...rest, updatedAt: now }
}

function resizeSection(
  sectionId: string,
  frames: ReadonlyMap<string, CanvasFrame>,
  sections: ReadonlyMap<string, CanvasSection>,
  now: number,
  setSection: (sectionId: string, section: CanvasSection | null) => void,
): void {
  const section = sections.get(sectionId)
  if (!section) return
  const members = [...frames.values()].filter((frame) => (
    frame.sectionId === sectionId && frame.status !== 'archived'
  ))
  if (members.length === 0) {
    setSection(sectionId, null)
    return
  }
  setSection(sectionId, sectionAroundFrames({
    sectionId,
    sessionId: section.sessionId,
    title: section.title,
    frames: members,
    now,
    createdAt: section.createdAt,
  }))
}

function sectionAroundFrames(input: {
  sectionId: string
  sessionId: string
  title: string
  frames: readonly CanvasFrame[]
  now: number
  createdAt?: number
}): CanvasSection {
  const left = Math.min(...input.frames.map((frame) => frame.x))
  const top = Math.min(...input.frames.map((frame) => frame.y))
  const right = Math.max(...input.frames.map((frame) => frame.x + frame.width))
  const bottom = Math.max(...input.frames.map((frame) => frame.y + frame.height))
  return {
    sectionId: input.sectionId,
    sessionId: input.sessionId,
    title: input.title,
    x: left - CANVAS_LAYOUT.sectionSidePadding,
    y: top - CANVAS_LAYOUT.sectionHeaderSpace,
    width: right - left + CANVAS_LAYOUT.sectionSidePadding * 2,
    height: bottom - top + CANVAS_LAYOUT.sectionHeaderSpace
      + CANVAS_LAYOUT.sectionSidePadding,
    createdAt: input.createdAt ?? input.now,
    updatedAt: input.now,
  }
}

function projectionPatch<TFrame extends CanvasFrame, TSection extends CanvasSection>(
  frameIds: ReadonlySet<string>,
  sectionIds: ReadonlySet<string>,
  frames: ReadonlyMap<string, TFrame>,
  sections: ReadonlyMap<string, TSection>,
): CanvasProjectionPatch {
  return {
    frames: [...frameIds].map((id) => ({ id, value: frames.get(id) ?? null })),
    sections: [...sectionIds].map((id) => ({ id, value: sections.get(id) ?? null })),
  }
}

function nextGroupTitle(sections: Iterable<CanvasSection>): string {
  const count = [...sections].filter((section) => section.title.startsWith('分组')).length
  return `分组 ${count + 1}`
}

function copyTitle(title: string): string {
  return `${title} · 副本`
}
