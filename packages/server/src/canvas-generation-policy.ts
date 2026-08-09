import type {
  CanvasAttachment,
  CanvasFrame,
  CanvasFrameRef,
  CanvasGenerationIntent,
  CanvasSection,
  CanvasSectionRef,
} from '@design-agent/shared'

export interface EvaluateCanvasGenerationIntentInput {
  intent: CanvasGenerationIntent
  frames: readonly CanvasFrame[]
  sections: readonly CanvasSection[]
  attachments: readonly CanvasAttachment[]
  userText: string
  scopeExpansionApproved?: boolean
}

export type CanvasGenerationIntentDecision =
  | { status: 'accepted' }
  | { status: 'confirmation_required'; reason: string }
  | { status: 'rejected'; reason: string }

const REASONS = {
  duplicateOutputKey: 'Each Canvas output key must be unique.',
  duplicateGroupKey: 'Each Canvas group key must be unique.',
  unknownGroup: 'Every output groupKey must reference a declared group.',
  emptyGroup: 'Every Canvas group must contain at least one output with the matching groupKey.',
  missingGroupTitle: 'A new Canvas Section group must declare a title.',
  conflictingGroupPlacement: 'A Canvas group cannot use basedOnSection and targetSectionId together.',
  unavailableFrame: 'The intent references a Frame snapshot that is not available.',
  unavailableSection: 'The intent references a Section that is not available.',
  invalidSectionSnapshot: 'The Section snapshot does not match its frozen Frame members.',
  incompleteSection: 'A Section derivation must produce exactly one output for every frozen member.',
  ambiguousScope: 'The requested source is outside the selected Canvas context and is not uniquely named.',
} as const

export function evaluateCanvasGenerationIntent(
  input: EvaluateCanvasGenerationIntentInput,
): CanvasGenerationIntentDecision {
  const intent = normalizeCanvasGenerationIntent(input.intent, input.frames)
  const outputKeys = intent.outputs.map((output) => output.key)
  if (new Set(outputKeys).size !== outputKeys.length) {
    return rejected(REASONS.duplicateOutputKey)
  }

  const groups = intent.groups ?? []
  const groupKeys = groups.map((group) => group.key)
  if (new Set(groupKeys).size !== groupKeys.length) {
    return rejected(REASONS.duplicateGroupKey)
  }

  const declaredGroupKeys = new Set(groupKeys)
  if (intent.outputs.some((output) => output.groupKey && !declaredGroupKeys.has(output.groupKey))) {
    return rejected(REASONS.unknownGroup)
  }
  if (groups.some((group) => !intent.outputs.some((output) => output.groupKey === group.key))) {
    return rejected(REASONS.emptyGroup)
  }
  if (groups.some((group) => group.basedOnSection && group.targetSectionId)) {
    return rejected(REASONS.conflictingGroupPlacement)
  }
  if (groups.some((group) => !group.targetSectionId && !group.title)) {
    return rejected(REASONS.missingGroupTitle)
  }

  const doneFrames = input.frames.filter(
    (frame): frame is Extract<CanvasFrame, { status: 'done' }> => frame.status === 'done',
  )
  const frameById = new Map(doneFrames.map((frame) => [frame.frameId, frame]))
  const sourceRefs = [
    ...intent.references,
    ...intent.outputs.flatMap((output) => output.basedOn ? [output.basedOn] : []),
  ]
  if (sourceRefs.some((reference) => !matchesFrameSnapshot(frameById, reference))) {
    return rejected(REASONS.unavailableFrame)
  }

  const sectionById = new Map(input.sections.map((section) => [section.sectionId, section]))
  for (const group of groups) {
    if (group.targetSectionId && !sectionById.has(group.targetSectionId)) {
      return rejected(REASONS.unavailableSection)
    }
    if (!group.basedOnSection) continue
    if (!sectionById.has(group.basedOnSection.sectionId)) {
      return rejected(REASONS.unavailableSection)
    }
    if (!matchesSectionSnapshot(group.basedOnSection, frameById, input.frames)) {
      return rejected(REASONS.invalidSectionSnapshot)
    }
    if (!coversSectionExactlyOnce(intent, group.key, group.basedOnSection)) {
      return rejected(REASONS.incompleteSection)
    }
  }

  if (!input.scopeExpansionApproved) {
    const selectedFrameIds = selectedFrames(input.attachments)
    for (const reference of sourceRefs) {
      if (selectedFrameIds.has(reference.frameId)) continue
      const frame = frameById.get(reference.frameId)!
      if (!isUniquelyNamed(frame, doneFrames, input.userText)) {
        return confirmationRequired(REASONS.ambiguousScope)
      }
    }

    for (const group of groups) {
      if (group.targetSectionId) {
        if (selectedTargetSection(input.attachments, group.targetSectionId)) continue
        const section = sectionById.get(group.targetSectionId)!
        if (!isUniqueTitleMention(section.title, input.sections, input.userText)) {
          return confirmationRequired(REASONS.ambiguousScope)
        }
        continue
      }
      const sectionRef = group.basedOnSection
      if (!sectionRef || selectedSection(input.attachments, sectionRef)) continue
      const section = sectionById.get(sectionRef.sectionId)!
      if (!isUniqueTitleMention(section.title, input.sections, input.userText)) {
        return confirmationRequired(REASONS.ambiguousScope)
      }
    }
  }

  return { status: 'accepted' }
}

function selectedTargetSection(
  attachments: readonly CanvasAttachment[],
  sectionId: string,
): boolean {
  return attachments.some((attachment) => attachment.sectionId === sectionId)
}

/**
 * A basedOn source is already available to the Agent as read-only input. Models
 * sometimes repeat that exact snapshot in references; basedOn is the stronger
 * role, so remove only the byte-identical redundant reference. A conflicting
 * revision is retained and rejected by the normal snapshot validation.
 */
export function normalizeCanvasGenerationIntent(
  intent: CanvasGenerationIntent,
  frames: readonly CanvasFrame[] = [],
): CanvasGenerationIntent {
  const outputBases = new Set(intent.outputs.flatMap((output) => (
    output.basedOn
      ? [`${output.basedOn.frameId}:${output.basedOn.snapshotRevision}`]
      : []
  )))
  const references = intent.references.filter((reference) => (
    !outputBases.has(`${reference.frameId}:${reference.snapshotRevision}`)
  ))
  const logicalPageIdByFrameId = new Map(
    frames.map((frame) => [frame.frameId, frame.logicalPageId]),
  )
  const outputs = intent.outputs.map((output) => {
    const sourceLogicalPageId = output.basedOn
      ? logicalPageIdByFrameId.get(output.basedOn.frameId)
      : undefined
    return sourceLogicalPageId && sourceLogicalPageId !== output.logicalPageId
      ? { ...output, logicalPageId: sourceLogicalPageId }
      : output
  })
  return references.length === intent.references.length
    && outputs.every((output, index) => output === intent.outputs[index])
      ? intent
      : { ...intent, references, outputs }
}

function matchesFrameSnapshot(
  frames: ReadonlyMap<string, Extract<CanvasFrame, { status: 'done' }>>,
  reference: CanvasFrameRef,
): boolean {
  return frames.get(reference.frameId)?.snapshotRevision === reference.snapshotRevision
}

function matchesSectionSnapshot(
  section: CanvasSectionRef,
  frames: ReadonlyMap<string, Extract<CanvasFrame, { status: 'done' }>>,
  allFrames: readonly CanvasFrame[],
): boolean {
  const currentMembers = allFrames.filter((frame) => (
    frame.sectionId === section.sectionId && frame.status !== 'archived'
  ))
  if (currentMembers.length !== section.members.length) return false
  if (currentMembers.some((frame) => frame.status !== 'done')) return false
  const memberIds = new Set<string>()
  for (const member of section.members) {
    const frame = frames.get(member.frameId)
    if (
      memberIds.has(member.frameId)
      || frame?.sectionId !== section.sectionId
      || frame.snapshotRevision !== member.snapshotRevision
    ) {
      return false
    }
    memberIds.add(member.frameId)
  }
  return true
}

function coversSectionExactlyOnce(
  intent: CanvasGenerationIntent,
  groupKey: string,
  section: CanvasSectionRef,
): boolean {
  const expectedMembers = new Set(section.members.map((member) => member.frameId))
  const coveredMembers = intent.outputs
    .filter((output) => output.groupKey === groupKey)
    .map((output) => output.basedOn?.frameId)

  return coveredMembers.length === expectedMembers.size
    && coveredMembers.every((frameId) => frameId !== undefined && expectedMembers.has(frameId))
    && new Set(coveredMembers).size === coveredMembers.length
}

function selectedFrames(attachments: readonly CanvasAttachment[]): ReadonlySet<string> {
  const selected = new Set<string>()
  for (const attachment of attachments) {
    if (attachment.kind === 'canvas_frame') {
      selected.add(attachment.frameId)
      continue
    }
    for (const member of attachment.members) selected.add(member.frameId)
  }
  return selected
}

function selectedSection(
  attachments: readonly CanvasAttachment[],
  expected: CanvasSectionRef,
): boolean {
  return attachments.some((attachment) => (
    attachment.kind === 'canvas_section'
    && sameSectionRef(attachment, expected)
  ))
}

function sameSectionRef(left: CanvasSectionRef, right: CanvasSectionRef): boolean {
  if (left.sectionId !== right.sectionId || left.members.length !== right.members.length) return false
  const rightMembers = new Map(
    right.members.map((member) => [member.frameId, member.snapshotRevision]),
  )
  return left.members.every((member) => (
    rightMembers.get(member.frameId) === member.snapshotRevision
  ))
}

function isUniquelyNamed(
  frame: Extract<CanvasFrame, { status: 'done' }>,
  frames: readonly Extract<CanvasFrame, { status: 'done' }>[],
  userText: string,
): boolean {
  return isUniqueTitleMention(frame.title, frames, userText)
}

function isUniqueTitleMention(
  title: string,
  candidates: readonly { title: string }[],
  userText: string,
): boolean {
  const normalizedTitle = normalizeText(title)
  if (!normalizedTitle || !normalizeText(userText).includes(normalizedTitle)) return false
  return candidates.filter((candidate) => normalizeText(candidate.title) === normalizedTitle).length === 1
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase()
}

function rejected(reason: string): CanvasGenerationIntentDecision {
  return { status: 'rejected', reason }
}

function confirmationRequired(reason: string): CanvasGenerationIntentDecision {
  return { status: 'confirmation_required', reason }
}
