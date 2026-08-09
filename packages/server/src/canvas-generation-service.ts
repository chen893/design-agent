import { existsSync, lstatSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  DEFAULT_DESIGN_SKILL_ID,
  canvasPageIdFromHtmlPath,
  createDesignProject,
  prepareDesignProjectAssets,
  resolveDesignSkill,
} from '@design-agent/agent-core'
import {
  CanvasGenerationIntentSchema,
  type CanvasGenerationDeclarationResult,
  type CanvasGenerationIntent,
  type CanvasGenerationTarget,
} from '@design-agent/shared'
import {
  evaluateCanvasGenerationIntent,
  normalizeCanvasGenerationIntent,
} from './canvas-generation-policy.js'
import type { CanvasArtifactStore } from './canvas-revisions.js'
import type { RuntimeStore } from './runtime-store.js'

export class CanvasGenerationService {
  constructor(private readonly dependencies: {
    store: RuntimeStore
    artifacts: Pick<CanvasArtifactStore, 'materializeFrameDraft'>
  }) {}

  prepareRecovery(turnId: string): CanvasGenerationDeclarationResult | undefined {
    const turn = this.dependencies.store.requireTurn(turnId)
    const generation = this.dependencies.store.canvasGenerationForTurn(turnId)
    if (
      turn.intent.type !== 'recover'
      || !generation?.intent
      || !generation.targets?.length
      || (generation.state !== 'failed' && generation.state !== 'interrupted')
    ) {
      return undefined
    }
    return this.declare({
      turnId,
      intent: generation.intent,
      scopeExpansionApproved: true,
    })
  }

  declare(input: {
    turnId: string
    intent: CanvasGenerationIntent
    scopeExpansionApproved?: boolean
  }): CanvasGenerationDeclarationResult {
    const parsedIntent = CanvasGenerationIntentSchema.parse(input.intent)
    const turn = this.dependencies.store.requireTurn(input.turnId)
    const generation = this.dependencies.store.canvasGenerationForTurn(input.turnId)
    if (!generation) {
      return { status: 'rejected', reason: 'This turn does not own a Canvas generation batch.' }
    }
    const frames = this.dependencies.store.listCanvasFrames(turn.sessionId)
    const intent = normalizeCanvasGenerationIntent(parsedIntent, frames)
    if (
      generation.intent
      && generation.intentDigest
      && !isDeepStrictEqual(generation.intent, intent)
    ) {
      return {
        status: 'rejected',
        reason: 'This turn already accepted a different Canvas declaration. '
          + 'Do not retry by removing or adding requested outputs or groups; '
          + 'only the targets from the accepted manifest are writable.',
      }
    }
    const decision = evaluateCanvasGenerationIntent({
      intent,
      frames,
      sections: this.dependencies.store.listCanvasSections(turn.sessionId),
      attachments: generation.attachments,
      userText: userTextForTurn(turn.intent),
      scopeExpansionApproved: input.scopeExpansionApproved || Boolean(generation.targets?.length),
    })
    if (decision.status === 'rejected') return decision
    if (decision.status === 'confirmation_required') {
      this.dependencies.store.markCanvasGenerationAwaitingConfirmation(input.turnId, intent)
      return decision
    }

    const existing = this.dependencies.store.canvasGenerationForTurn(input.turnId)
    const manifest = this.dependencies.store.acceptCanvasGenerationIntent(input.turnId, intent)
    if (
      existing?.targets?.length
      && (existing.state === 'generating'
        || existing.state === 'publishing'
        || existing.state === 'succeeded')
    ) {
      return { status: 'accepted', manifest }
    }

    const session = this.dependencies.store.requireSessionRecord(turn.sessionId)
    const targetProjectDirs = [...new Set(manifest.targets.map((target) => (
      join(session.workspacePath, target.projectId)
    )))]
    const materialization = inspectTargetProjects(session.workspacePath, manifest.targets)
    const allTargetsComplete = [...materialization.values()].every((state) => state === 'complete')
    const hasInvalidTarget = [...materialization.values()].some((state) => state === 'invalid')
    if (existing?.targets?.length && existing.state === 'accepted' && allTargetsComplete) {
      this.dependencies.store.markCanvasGenerationMaterialized(
        manifest.generationId,
        input.turnId,
      )
      return { status: 'accepted', manifest }
    }
    if (
      existing?.targets?.length
      && (existing.state === 'failed' || existing.state === 'interrupted')
    ) {
      if (hasInvalidTarget) {
        return {
          status: 'rejected',
          reason: 'Canvas retry target files conflict with the accepted manifest.',
        }
      }
      this.dependencies.store.retryCanvasGeneration(
        manifest.generationId,
        input.turnId,
        allTargetsComplete ? 'generating' : 'accepted',
      )
      if (allTargetsComplete) return { status: 'accepted', manifest }
    } else if (hasInvalidTarget) {
      this.dependencies.store.failCanvasGeneration(
        manifest.generationId,
        '设计稿目录与生成清单冲突',
        input.turnId,
      )
      return {
        status: 'rejected',
        reason: 'Canvas target files conflict with the accepted manifest.',
      }
    }

    const designSkill = resolveDesignSkill(session.designSkillId ?? DEFAULT_DESIGN_SKILL_ID)
    const framesById = new Map(
      frames.map((frame) => [frame.frameId, frame]),
    )
    const outputs = new Map(intent.outputs.map((output) => [output.key, output]))
    const initiallyExisting = new Set(targetProjectDirs.filter(existsSync))
    try {
      for (const target of manifest.targets) {
        if (materialization.get(target.projectId) === 'complete') continue
        const output = outputs.get(target.outputKey)
        if (!output) throw new Error(`Canvas target has no declared output: ${target.outputKey}`)
        const projectDir = join(session.workspacePath, target.projectId)
        if (output.basedOn) {
          const source = framesById.get(output.basedOn.frameId)
          if (!source || source.status !== 'done') {
            throw new Error(`Canvas source Frame is not available: ${output.basedOn.frameId}`)
          }
          const draft = this.dependencies.artifacts.materializeFrameDraft(session, {
            sourcePageId: canvasPageIdFromHtmlPath(source.path),
            sourceRevision: output.basedOn.snapshotRevision,
            targetProjectId: target.projectId,
            targetTitle: output.title,
          })
          if (draft.pagePath !== target.path) {
            throw new Error('Canvas materialized target path does not match its manifest')
          }
          const preparedAssets = prepareDesignProjectAssets({
            projectDir: draft.projectDir,
            projectAssets: designSkill.projectAssets.map((asset) => ({
              ...asset,
              sourceRoot: designSkill.dir,
            })),
          })
          if (!preparedAssets.ok) throw new Error(preparedAssets.error)
        } else {
          const slug = basename(target.path, '.html')
          const created = createDesignProject({
            workspacePath: session.workspacePath,
            projectName: target.projectId,
            projectDisplayName: output.title,
            deviceType: output.deviceType,
            pages: [{
              slug,
              title: output.title,
              previewDeviceType: output.deviceType,
              previewFrame: output.previewFrame,
            }],
            projectAssets: designSkill.projectAssets.map((asset) => ({
              ...asset,
              sourceRoot: designSkill.dir,
            })),
          })
          if (!created.ok) throw new Error(created.error)
          const relativePath = `${target.projectId}/${created.pages[0]!.htmlSrc}`
          if (relativePath !== target.path) {
            throw new Error('Canvas scaffold target path does not match its manifest')
          }
        }
      }
      this.dependencies.store.markCanvasGenerationMaterialized(manifest.generationId, input.turnId)
      return { status: 'accepted', manifest }
    } catch (error) {
      for (const projectDir of targetProjectDirs) {
        if (!initiallyExisting.has(projectDir)) removeRegularDirectory(projectDir)
      }
      const reason = error instanceof Error ? error.message : String(error)
      console.error(
        `[canvas-generation] failed to prepare generation ${manifest.generationId}:`,
        reason,
      )
      this.dependencies.store.failCanvasGeneration(
        manifest.generationId,
        '设计稿准备失败，请重试当前任务',
        input.turnId,
      )
      return { status: 'rejected', reason: 'Canvas targets could not be prepared for this turn.' }
    }
  }
}

type TargetMaterialization = 'missing' | 'complete' | 'invalid'

function inspectTargetProjects(
  workspacePath: string,
  targets: readonly CanvasGenerationTarget[],
): ReadonlyMap<string, TargetMaterialization> {
  const targetsByProject = new Map<string, CanvasGenerationTarget[]>()
  for (const target of targets) {
    const projectTargets = targetsByProject.get(target.projectId) ?? []
    projectTargets.push(target)
    targetsByProject.set(target.projectId, projectTargets)
  }
  return new Map([...targetsByProject].map(([projectId, projectTargets]) => [
    projectId,
    inspectTargetProject(workspacePath, projectId, projectTargets),
  ]))
}

function inspectTargetProject(
  workspacePath: string,
  projectId: string,
  targets: readonly CanvasGenerationTarget[],
): TargetMaterialization {
  const projectDir = join(workspacePath, projectId)
  if (!existsSync(projectDir)) return 'missing'
  if (!isRegularDirectory(projectDir)) return 'invalid'
  const requiredFiles = [
    join(projectDir, `${projectId}.design`),
    ...targets.map((target) => join(workspacePath, target.path)),
  ]
  return requiredFiles.every(isRegularFile) ? 'complete' : 'invalid'
}

function isRegularDirectory(path: string): boolean {
  const entry = lstatSync(path)
  return !entry.isSymbolicLink() && entry.isDirectory()
}

function isRegularFile(path: string): boolean {
  if (!existsSync(path)) return false
  const entry = lstatSync(path)
  return !entry.isSymbolicLink() && entry.isFile()
}

function removeRegularDirectory(path: string): void {
  if (!existsSync(path)) return
  const entry = lstatSync(path)
  if (entry.isSymbolicLink() || !entry.isDirectory()) return
  rmSync(path, { recursive: true, force: true })
}

function userTextForTurn(intent: ReturnType<RuntimeStore['requireTurn']>['intent']): string {
  if (intent.type === 'prompt') return intent.task.prompt
  if (intent.type === 'steer') return intent.text
  return ''
}
