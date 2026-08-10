import type {
  AskUserQuestionItem,
  CanvasFrame,
  CanvasGenerationBatch,
  CanvasGenerationIntent,
  CanvasSection,
} from '@design-agent/shared'

export function buildCanvasContext(
  generation: CanvasGenerationBatch,
  allFrames: CanvasFrame[],
  sections: CanvasSection[],
  generationBatches: CanvasGenerationBatch[],
): string {
  const frameById = new Map(allFrames.map((frame) => [frame.frameId, frame]))
  const availableFrames = allFrames
    .filter((frame) => frame.status !== 'archived')
    .map((frame) => ({
      frameId: frame.frameId,
      title: frame.title,
      logicalPageId: frame.logicalPageId,
      projectId: frame.projectId,
      path: frame.path,
      status: frame.status,
      sectionId: frame.sectionId,
      parentFrameId: frame.parentFrameId,
      generationId: frame.generationId,
      baseSnapshotRevision: frame.baseSnapshotRevision,
      ...('snapshotRevision' in frame ? { snapshotRevision: frame.snapshotRevision } : {}),
      createdAt: frame.createdAt,
      updatedAt: frame.updatedAt,
    }))
  const batches = generationBatches
    .filter((batch) => batch.targets?.length)
    .map((batch) => {
      const frameIds = batch.targets!.map((target) => target.frameId)
      const unavailableFrameIds = frameIds.filter((frameId) => {
        const frame = frameById.get(frameId)
        return !frame || frame.status !== 'done'
      })
      return {
        generationId: batch.generationId,
        state: batch.state,
        frameIds,
        sectionIds: [...new Set(batch.targets!
          .flatMap((target) => target.sectionId ? [target.sectionId] : []))],
        isComplete: batch.state === 'succeeded' && unavailableFrameIds.length === 0,
        ...(unavailableFrameIds.length ? { unavailableFrameIds } : {}),
        createdAt: batch.createdAt,
        completedAt: batch.completedAt,
      }
    })
  return `<canvas_context selection_semantics="neutral" canvas_revision="${generation.canvasRevision}">
${JSON.stringify({
    attachments: generation.attachments,
    availableFrames,
    sections,
    generationBatches: batches,
  })}
</canvas_context>`
}

export function buildCanvasScopeQuestion(
  frames: CanvasFrame[],
  intent: CanvasGenerationIntent,
): AskUserQuestionItem {
  const frameById = new Map(frames.map((frame) => [frame.frameId, frame]))
  const references = intent.references
    .map((reference) => frameById.get(reference.frameId)?.title ?? reference.frameId)
  const bases = intent.outputs.flatMap((output) => output.basedOn
    ? [frameById.get(output.basedOn.frameId)?.title ?? output.basedOn.frameId]
    : [])
  const scope = [
    references.length ? `参考：${references.join('、')}` : '',
    bases.length ? `基于：${bases.join('、')}` : '',
    `新增 ${intent.outputs.length} 个 Frame`,
  ].filter(Boolean).join('；')
  return {
    header: '确认生成范围',
    question: `${scope}。是否继续？`,
    options: [
      { label: '按此范围生成', description: '创建隔离草稿，源设计稿保持不变。' },
      { label: '取消', description: '不创建任何新设计稿。' },
    ],
  }
}
