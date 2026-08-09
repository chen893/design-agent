import type {
  CanvasFrame,
  CanvasGenerationIntent,
  CanvasGenerationTarget,
  CanvasSection,
  DesignDeviceType,
} from '@design-agent/shared'
import { CANVAS_LAYOUT } from '@design-agent/shared'
const DRAFT_GENERATION_KEY_CHARACTERS = 16

const DEFAULT_FRAME_SIZE: Record<DesignDeviceType, { width: number; height: number }> = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 768, height: 1_024 },
  desktop: { width: 1_440, height: 900 },
  freeSize: { width: 1_440, height: 1_000 },
}

export interface PlannedCanvasGeneration {
  targets: CanvasGenerationTarget[]
  frames: CanvasFrame[]
  sections: CanvasSection[]
}

export function planCanvasGenerationTargets(input: {
  generationId: string
  sessionId: string
  intent: CanvasGenerationIntent
  existingFrames: readonly CanvasFrame[]
  existingSections: readonly CanvasSection[]
  now: number
  createId: () => string
}): PlannedCanvasGeneration {
  const frameById = new Map(input.existingFrames.map((frame) => [frame.frameId, frame]))
  const groups = new Map((input.intent.groups ?? []).map((group) => [group.key, group]))
  const sectionIdByGroup = new Map<string, string>()
  for (const group of groups.values()) {
    sectionIdByGroup.set(group.key, group.targetSectionId ?? input.createId())
  }

  const targets: CanvasGenerationTarget[] = []
  const frames = input.intent.outputs.map((output, index): CanvasFrame => {
    const source = output.basedOn ? frameById.get(output.basedOn.frameId) : undefined
    const frameId = input.createId()
    const projectId = draftProjectId(input.generationId, index)
    const sourceRelativePath = source?.path?.split('/').slice(1).join('/')
    const path = `${projectId}/${sourceRelativePath || `pages/${pageSlug(output.logicalPageId, index)}.html`}`
    const sectionId = output.groupKey ? sectionIdByGroup.get(output.groupKey) : undefined
    const deviceType = output.deviceType ?? source?.deviceType ?? 'desktop'
    const previewFrame = output.previewFrame ?? source?.previewFrame ?? 'host'
    const dimensions = source
      ? { width: source.width, height: source.height }
      : DEFAULT_FRAME_SIZE[deviceType]

    targets.push({
      outputKey: output.key,
      frameId,
      projectId,
      path,
      ...(source ? { basedOnFrameId: source.frameId } : {}),
      ...(sectionId ? { sectionId } : {}),
    })
    return {
      frameId,
      sessionId: input.sessionId,
      projectId,
      logicalPageId: output.logicalPageId,
      ...(sectionId ? { sectionId } : {}),
      ...(source ? {
        parentFrameId: source.frameId,
        baseSnapshotRevision: output.basedOn!.snapshotRevision,
        baseContentUrl: source.status === 'done' ? source.contentUrl : undefined,
      } : {}),
      generationId: input.generationId,
      title: output.title,
      path,
      deviceType,
      previewFrame,
      status: 'generating',
      x: 0,
      y: 0,
      width: dimensions.width,
      height: dimensions.height,
      createdAt: input.now,
      updatedAt: input.now,
    }
  })

  const frameByOutputKey = new Map(
    frames.map((frame, index) => [input.intent.outputs[index]!.key, frame]),
  )
  const outputByFrameId = new Map(
    frames.map((frame, index) => [frame.frameId, input.intent.outputs[index]!] as const),
  )
  const sections: CanvasSection[] = []
  const existingSectionGroups = [...groups.values()].filter((group) => group.targetSectionId)
  for (const group of existingSectionGroups) {
    const section = input.existingSections.find(
      (candidate) => candidate.sectionId === group.targetSectionId,
    )!
    const currentMembers = input.existingFrames.filter((frame) => (
      frame.sectionId === section.sectionId && frame.status !== 'archived'
    ))
    const members = input.intent.outputs
      .filter((output) => output.groupKey === group.key)
      .map((output) => frameByOutputKey.get(output.key)!)
    const memberRight = currentMembers.length > 0
      ? Math.max(...currentMembers.map((frame) => frame.x + frame.width))
      : section.x + CANVAS_LAYOUT.sectionSidePadding
    const memberTop = currentMembers.length > 0
      ? Math.min(...currentMembers.map((frame) => frame.y))
      : section.y + CANVAS_LAYOUT.sectionHeaderSpace
    placeFramesAsBlock(
      members,
      outputByFrameId,
      frameById,
      memberRight + CANVAS_LAYOUT.frameGap,
      memberTop,
      false,
    )
    sections.push(expandSectionToContainFrames(section, members, input.now))
  }

  const placedExistingSectionFrames = existingSectionGroups.flatMap((group) => (
    input.intent.outputs
      .filter((output) => output.groupKey === group.key)
      .map((output) => frameByOutputKey.get(output.key)!)
  ))
  const blockX = canvasRightEdge(
    [...input.existingFrames, ...placedExistingSectionFrames],
    [...input.existingSections, ...sections],
  ) + CANVAS_LAYOUT.derivationGap
  let blockY = canvasTopEdge(input.existingFrames, input.existingSections)

  for (const group of groups.values()) {
    if (group.targetSectionId) continue
    const members = input.intent.outputs
      .filter((output) => output.groupKey === group.key)
      .map((output) => frameByOutputKey.get(output.key)!)
    placeFramesAsBlock(members, outputByFrameId, frameById, blockX, blockY, true)
    const section = sectionAroundFrames({
      sectionId: sectionIdByGroup.get(group.key)!,
      sessionId: input.sessionId,
      title: group.title!,
      frames: members,
      now: input.now,
    })
    sections.push(section)
    blockY = section.y + section.height + CANVAS_LAYOUT.derivationGap
  }

  const ungrouped = input.intent.outputs
    .filter((output) => !output.groupKey)
    .map((output) => frameByOutputKey.get(output.key)!)
  placeFramesAsBlock(ungrouped, outputByFrameId, frameById, blockX, blockY, false)

  return { targets, frames, sections }
}

function placeFramesAsBlock(
  frames: CanvasFrame[],
  outputByFrameId: ReadonlyMap<string, CanvasGenerationIntent['outputs'][number]>,
  sourceById: ReadonlyMap<string, CanvasFrame>,
  originX: number,
  originY: number,
  sectioned: boolean,
): void {
  if (frames.length === 0) return
  const basedFrames = frames.filter((frame) => outputByFrameId.get(frame.frameId)?.basedOn)
  const sources = basedFrames.map((frame) => (
    sourceById.get(outputByFrameId.get(frame.frameId)!.basedOn!.frameId)!
  ))
  const sourceMinX = sources.length > 0 ? Math.min(...sources.map((source) => source.x)) : 0
  const sourceMinY = sources.length > 0 ? Math.min(...sources.map((source) => source.y)) : 0
  const paddingX = sectioned ? CANVAS_LAYOUT.sectionSidePadding : 0
  const paddingY = sectioned ? CANVAS_LAYOUT.sectionHeaderSpace : 0
  const placed: CanvasFrame[] = []

  for (const frame of basedFrames) {
    const source = sourceById.get(outputByFrameId.get(frame.frameId)!.basedOn!.frameId)!
    frame.x = originX + paddingX + source.x - sourceMinX
    frame.y = originY + paddingY + source.y - sourceMinY
    movePastOverlaps(frame, placed)
    placed.push(frame)
  }

  const blankFrames = frames.filter((candidate) => !outputByFrameId.get(candidate.frameId)?.basedOn)
  const blankOriginX = placed.length > 0
    ? Math.max(...placed.map((frame) => frame.x + frame.width)) + CANVAS_LAYOUT.frameGap
    : originX + paddingX
  let blankX = blankOriginX
  let blankY = originY + paddingY
  let rowHeight = 0
  const columns = Math.min(blankFrames.length, CANVAS_LAYOUT.autoLayoutMaxColumns)
  for (const [index, frame] of blankFrames.entries()) {
    frame.x = blankX
    frame.y = blankY
    movePastOverlaps(frame, placed)
    placed.push(frame)
    rowHeight = Math.max(rowHeight, frame.height)
    const rowComplete = columns > 0 && (index + 1) % columns === 0
    if (rowComplete) {
      blankX = blankOriginX
      blankY += rowHeight + CANVAS_LAYOUT.frameGap
      rowHeight = 0
    } else {
      blankX = frame.x + frame.width + CANVAS_LAYOUT.frameGap
    }
  }
}

function movePastOverlaps(frame: CanvasFrame, placed: readonly CanvasFrame[]): void {
  while (placed.some((candidate) => rectanglesOverlap(frame, candidate))) {
    frame.x = Math.max(...placed.map((candidate) => candidate.x + candidate.width))
      + CANVAS_LAYOUT.frameGap
  }
}

function rectanglesOverlap(left: CanvasFrame, right: CanvasFrame): boolean {
  return left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y
}

function sectionAroundFrames(input: {
  sectionId: string
  sessionId: string
  title: string
  frames: readonly CanvasFrame[]
  now: number
}): CanvasSection {
  if (input.frames.length === 0) throw new Error('Canvas Section must contain an output Frame')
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
    createdAt: input.now,
    updatedAt: input.now,
  }
}

function expandSectionToContainFrames(
  section: CanvasSection,
  frames: readonly CanvasFrame[],
  now: number,
): CanvasSection {
  if (frames.length === 0) return section
  const left = Math.min(
    section.x,
    ...frames.map((frame) => frame.x - CANVAS_LAYOUT.sectionSidePadding),
  )
  const top = Math.min(
    section.y,
    ...frames.map((frame) => frame.y - CANVAS_LAYOUT.sectionHeaderSpace),
  )
  const right = Math.max(
    section.x + section.width,
    ...frames.map((frame) => (
      frame.x + frame.width + CANVAS_LAYOUT.sectionSidePadding
    )),
  )
  const bottom = Math.max(
    section.y + section.height,
    ...frames.map((frame) => (
      frame.y + frame.height + CANVAS_LAYOUT.sectionSidePadding
    )),
  )
  return {
    ...section,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    updatedAt: now,
  }
}

function draftProjectId(generationId: string, index: number): string {
  const stableGenerationKey = generationId.replaceAll('-', '')
    .slice(0, DRAFT_GENERATION_KEY_CHARACTERS)
  return `draft-${stableGenerationKey}-${index + 1}`
}

function pageSlug(logicalPageId: string, index: number): string {
  const normalized = logicalPageId
    .normalize('NFKD')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return normalized || `page-${index + 1}`
}

function canvasRightEdge(
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
): number {
  return [
    ...frames.map((frame) => frame.x + frame.width),
    ...sections.map((section) => section.x + section.width),
    0,
  ].reduce((maximum, edge) => Math.max(maximum, edge), 0)
}

function canvasTopEdge(
  frames: readonly CanvasFrame[],
  sections: readonly CanvasSection[],
): number {
  return Math.min(
    ...frames.map((frame) => frame.y),
    ...sections.map((section) => section.y),
    0,
  )
}
