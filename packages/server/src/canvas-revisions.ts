import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  computeWorkspaceProjectRevision,
  resolveWorkspacePath,
  type WorkspaceRevisionLimits,
} from '@design-agent/agent-core'
import {
  CanvasProjectRevisionSchema,
  DesignDeviceTypeSchema,
  DesignPreviewFrameSchema,
  RUNTIME_PROTOCOL_LIMITS,
  type DesignDeviceType,
  type DesignPreviewFrame,
} from '@design-agent/shared'
import { z } from 'zod'

const PROJECT_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MIN_REVISION_METADATA_BYTES = 64 * 1024
const MAX_JSON_BYTES_PER_STRING_CODE_UNIT = 6
const PROJECT_FILE_METADATA_OVERHEAD_BYTES = 256

const StoredPageRevisionSchema = z.object({
  pageId: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPageIdCharacters),
  projectId: z.string().regex(PROJECT_ID_RE),
  revision: CanvasProjectRevisionSchema,
  title: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasTitleCharacters),
  path: z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters),
  deviceType: DesignDeviceTypeSchema.optional(),
  previewFrame: DesignPreviewFrameSchema.optional(),
  createdAt: z.number().int().nonnegative(),
}).strict()

const StoredProjectFileSchema = z.object({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().nonnegative(),
}).strict()

const StoredProjectRevisionSchema = z.object({
  projectId: z.string().regex(PROJECT_ID_RE),
  revision: CanvasProjectRevisionSchema,
  createdAt: z.number().int().nonnegative(),
  files: z.record(
    z.string().min(1).max(RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters),
    StoredProjectFileSchema,
  ),
}).strict()

const CanvasPublicationSchema = z.object({
  publicationId: z.string().uuid(),
  revisions: z.array(z.object({
    projectId: z.string().regex(PROJECT_ID_RE),
    revision: CanvasProjectRevisionSchema,
  }).strict()),
}).strict()

type StoredPageRevision = z.infer<typeof StoredPageRevisionSchema>
type StoredProjectRevision = z.infer<typeof StoredProjectRevisionSchema>
type CanvasPublication = z.infer<typeof CanvasPublicationSchema>

export interface CanvasArtifactSession {
  id: string
  workspacePath: string
}

export interface CanvasArtifactCaptureInput {
  pageId: string
  revision: string
  title: string
  path: string
  deviceType?: DesignDeviceType
  previewFrame?: DesignPreviewFrame
}

export interface MaterializeFrameDraftInput {
  sourcePageId: string
  sourceRevision: string
  targetProjectId: string
  targetTitle: string
}

export interface CanvasArtifactStoreOptions extends WorkspaceRevisionLimits {
  maxRevisionsPerPage: number
}

export class CanvasArtifactStore {
  private readonly limits: WorkspaceRevisionLimits
  private readonly maxRevisionsPerPage: number
  private readonly maxMetadataBytes: number

  constructor(options: CanvasArtifactStoreOptions) {
    this.limits = {
      maxCanvasProjectFileBytes: positiveInteger(
        options.maxCanvasProjectFileBytes,
        'maxCanvasProjectFileBytes',
      ),
      maxCanvasProjectTotalBytes: positiveInteger(
        options.maxCanvasProjectTotalBytes,
        'maxCanvasProjectTotalBytes',
      ),
      maxCanvasProjectFiles: positiveInteger(
        options.maxCanvasProjectFiles,
        'maxCanvasProjectFiles',
      ),
    }
    if (this.limits.maxCanvasProjectTotalBytes < this.limits.maxCanvasProjectFileBytes) {
      throw new Error('maxCanvasProjectTotalBytes must cover one project file')
    }
    this.maxRevisionsPerPage = positiveInteger(
      options.maxRevisionsPerPage,
      'maxRevisionsPerPage',
    )
    const maximumProjectMetadataBytes = this.limits.maxCanvasProjectFiles * (
      RUNTIME_PROTOCOL_LIMITS.canvasPathCharacters * MAX_JSON_BYTES_PER_STRING_CODE_UNIT
      + PROJECT_FILE_METADATA_OVERHEAD_BYTES
    )
    if (!Number.isSafeInteger(maximumProjectMetadataBytes)) {
      throw new Error('Canvas project metadata limit exceeds the safe integer range')
    }
    this.maxMetadataBytes = Math.max(
      MIN_REVISION_METADATA_BYTES,
      maximumProjectMetadataBytes,
    )
  }

  capture(session: CanvasArtifactSession, input: CanvasArtifactCaptureInput): void {
    assertRevision(input.revision)
    const { projectId, projectRelativePath } = parseWorkspacePagePath(input.path)
    const projectMetadataPath = this.projectMetadataPath(session, projectId, input.revision)
    let projectRevision: StoredProjectRevision
    if (existsSync(projectMetadataPath)) {
      projectRevision = this.readProjectMetadata(projectMetadataPath)
      if (projectRevision.projectId !== projectId || projectRevision.revision !== input.revision) {
        throw new Error('Canvas project revision metadata conflicts with an existing snapshot')
      }
    } else {
      const projectDir = this.resolveProjectDir(session, projectId)
      const snapshot = computeWorkspaceProjectRevision(projectDir, this.limits)
      if (snapshot.revision !== input.revision) {
        throw new Error('Canvas revision does not match persisted project bytes')
      }

      projectRevision = StoredProjectRevisionSchema.parse({
        projectId,
        revision: input.revision,
        createdAt: this.nextProjectTimestamp(session, projectId),
        files: Object.fromEntries(snapshot.files.map((file) => [
          file.relativePath,
          { digest: file.digest, bytes: file.bytes },
        ])),
      })
      for (const file of snapshot.files) {
        const content = readFileSync(file.absolutePath)
        const digest = createHash('sha256').update(content).digest('hex')
        if (digest !== file.digest) {
          throw new Error(`Canvas project changed while snapshotting: ${file.relativePath}`)
        }
        writeImmutableFile(this.blobPath(session, digest), content)
      }
      writeImmutableFile(
        projectMetadataPath,
        Buffer.from(`${JSON.stringify(projectRevision)}\n`, 'utf8'),
      )
    }
    if (!projectRevision.files[projectRelativePath]) {
      throw new Error('Canvas page is not part of its project revision')
    }

    const pageRevision = StoredPageRevisionSchema.parse({
      ...input,
      projectId,
      createdAt: projectRevision.createdAt,
    })
    const pageMetadataPath = this.pageMetadataPath(session, input.pageId, input.revision)
    if (existsSync(pageMetadataPath)) {
      const existing = this.readPageMetadata(pageMetadataPath)
      if (!samePageRevisionMetadata(existing, pageRevision)) {
        throw new Error('Canvas page revision metadata conflicts with an existing snapshot')
      }
    } else {
      writeImmutableFile(
        pageMetadataPath,
        Buffer.from(`${JSON.stringify(pageRevision)}\n`, 'utf8'),
      )
    }
  }

  preparePublication(session: CanvasArtifactSession, publicationId: string): void {
    const revisions: CanvasPublication['revisions'] = []
    for (const entry of readdirSync(session.workspacePath, { withFileTypes: true })) {
      if (!entry.isDirectory() || !PROJECT_ID_RE.test(entry.name)) continue
      const projectDir = this.resolveProjectDir(session, entry.name)
      const revision = computeWorkspaceProjectRevision(projectDir, this.limits).revision
      const metadataPath = this.projectMetadataPath(session, entry.name, revision)
      if (!existsSync(metadataPath)) continue
      revisions.push({ projectId: entry.name, revision })
      if (revisions.length > this.limits.maxCanvasProjectFiles) {
        throw new Error('Canvas publication contains too many projects')
      }
    }
    revisions.sort((left, right) => left.projectId.localeCompare(right.projectId))
    const publication = CanvasPublicationSchema.parse({ publicationId, revisions })
    writeImmutableFile(
      this.publicationPath(session, publicationId),
      Buffer.from(`${JSON.stringify(publication)}\n`, 'utf8'),
    )
  }

  commitPublication(session: CanvasArtifactSession, publicationId: string): void {
    const path = this.publicationPath(session, publicationId)
    if (!existsSync(path)) return
    this.publishManifest(session, this.readPublication(path))
    rmSync(path, { force: true })
    this.compactPublishedHistory(session)
    this.garbageCollect(session)
  }

  recoverPublications(
    session: CanvasArtifactSession,
    isSucceeded: (publicationId: string) => boolean,
  ): void {
    const directory = this.publicationDir(session)
    if (!existsSync(directory)) return
    const publications = readdirSync(directory)
      .filter((name) => name.endsWith('.json'))
      .map((name) => ({ path: join(directory, name), publication: this.readPublication(
        join(directory, name),
      ) }))
    if (publications.length === 0) return

    for (const { publication } of publications) {
      if (isSucceeded(publication.publicationId)) this.publishManifest(session, publication)
    }
    for (const { path } of publications) rmSync(path, { force: true })
    this.compactPublishedHistory(session)
    this.garbageCollect(session)
  }

  readFile(
    session: CanvasArtifactSession,
    pageId: string,
    revision: string,
    projectRelativePath: string,
  ): Buffer | undefined {
    assertRevision(revision)
    const relativePath = normalizeProjectRelativePath(projectRelativePath)
    const pageRevision = this.getPageRevision(session, pageId, revision)
    if (!pageRevision) return undefined
    const projectRevision = this.getProjectRevision(
      session,
      pageRevision.projectId,
      revision,
    )
    if (!projectRevision) return undefined
    const file = projectRevision.files[relativePath]
    if (!file) return undefined
    const blobPath = this.blobPath(session, file.digest)
    if (!existsSync(blobPath)) return undefined
    const stat = lstatSync(blobPath)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== file.bytes) return undefined
    const content = readFileSync(blobPath)
    if (createHash('sha256').update(content).digest('hex') !== file.digest) {
      throw new Error('Canvas revision blob failed its content hash check')
    }
    return content
  }

  materializeFrameDraft(
    session: CanvasArtifactSession,
    input: MaterializeFrameDraftInput,
  ): { projectDir: string; pagePath: string } {
    assertRevision(input.sourceRevision)
    if (!PROJECT_ID_RE.test(input.targetProjectId)) {
      throw new Error('Canvas draft project id is invalid')
    }
    const pageRevision = this.getPageRevision(
      session,
      input.sourcePageId,
      input.sourceRevision,
    )
    if (!pageRevision) throw new Error('Canvas source Frame snapshot is missing')
    const projectRevision = this.getProjectRevision(
      session,
      pageRevision.projectId,
      input.sourceRevision,
    )
    if (!projectRevision) throw new Error('Canvas source project snapshot is missing')

    const targetDir = join(session.workspacePath, input.targetProjectId)
    if (existsSync(targetDir)) throw new Error('Canvas draft project already exists')
    const stagingDir = join(
      session.workspacePath,
      `.${input.targetProjectId}.${randomUUID()}.staging`,
    )
    const sourceDesignPath = `${pageRevision.projectId}.design`
    const targetDesignPath = `${input.targetProjectId}.design`
    const pageRelativePath = parseWorkspacePagePath(pageRevision.path).projectRelativePath

    try {
      mkdirSync(stagingDir, { recursive: false })
      for (const [relativePath, file] of Object.entries(projectRevision.files)) {
        if (relativePath === sourceDesignPath) continue
        if (relativePath.startsWith('pages/') && relativePath !== pageRelativePath) continue
        const destination = resolveContainedPath(stagingDir, relativePath)
        mkdirSync(dirname(destination), { recursive: true })
        writeFileSync(destination, this.readBlob(session, file.digest, file.bytes), { flag: 'wx' })
      }

      const designFile = projectRevision.files[sourceDesignPath]
      if (!designFile) throw new Error('Canvas source project has no Host design document')
      const rawDesign = JSON.parse(
        this.readBlob(session, designFile.digest, designFile.bytes).toString('utf8'),
      ) as Record<string, unknown>
      const data = Array.isArray(rawDesign.data) ? rawDesign.data : []
      const targetNodes = data.filter((node) => {
        if (!node || typeof node !== 'object') return false
        const metadata = (node as { devMetadata?: unknown }).devMetadata
        return Boolean(
          metadata
          && typeof metadata === 'object'
          && (metadata as { htmlSrc?: unknown }).htmlSrc === pageRelativePath,
        )
      })
      if (targetNodes.length !== 1) {
        throw new Error('Canvas source Frame cannot be resolved in its Host design document')
      }
      const targetNode = { ...targetNodes[0] as Record<string, unknown>, title: input.targetTitle }
      const config = rawDesign.config && typeof rawDesign.config === 'object'
        ? rawDesign.config as Record<string, unknown>
        : {}
      const targetDesign = {
        ...rawDesign,
        data: [targetNode],
        config: { ...config, projectName: input.targetTitle },
      }
      writeFileSync(
        resolveContainedPath(stagingDir, targetDesignPath),
        `${JSON.stringify(targetDesign, null, 2)}\n`,
        { flag: 'wx' },
      )
      renameSync(stagingDir, targetDir)
    } catch (error) {
      rmSync(stagingDir, { recursive: true, force: true })
      throw error
    }
    return {
      projectDir: targetDir,
      pagePath: `${input.targetProjectId}/${pageRelativePath}`,
    }
  }

  private revisionRoot(session: CanvasArtifactSession): string {
    return join(dirname(session.workspacePath), 'canvas-revisions')
  }

  private blobPath(session: CanvasArtifactSession, digest: string): string {
    return join(this.revisionRoot(session), 'blobs', digest)
  }

  private projectDir(session: CanvasArtifactSession, projectId: string): string {
    return join(this.revisionRoot(session), 'projects', stableKey(projectId))
  }

  private projectMetadataPath(
    session: CanvasArtifactSession,
    projectId: string,
    revision: string,
  ): string {
    return join(this.projectDir(session, projectId), `${revision}.json`)
  }

  private publishedMarkerPath(
    session: CanvasArtifactSession,
    projectId: string,
    revision: string,
  ): string {
    return join(this.revisionRoot(session), 'published', stableKey(projectId), revision)
  }

  private publicationDir(session: CanvasArtifactSession): string {
    return join(this.revisionRoot(session), 'publications')
  }

  private publicationPath(session: CanvasArtifactSession, publicationId: string): string {
    const parsedId = z.string().uuid().parse(publicationId)
    return join(this.publicationDir(session), `${parsedId}.json`)
  }

  private pageDir(session: CanvasArtifactSession, pageId: string): string {
    return join(this.revisionRoot(session), 'pages', stableKey(pageId))
  }

  private pageMetadataPath(
    session: CanvasArtifactSession,
    pageId: string,
    revision: string,
  ): string {
    return join(this.pageDir(session, pageId), `${revision}.json`)
  }

  private getPageRevision(
    session: CanvasArtifactSession,
    pageId: string,
    revision: string,
  ): StoredPageRevision | undefined {
    const path = this.pageMetadataPath(session, pageId, revision)
    return existsSync(path) ? this.readPageMetadata(path) : undefined
  }

  private getProjectRevision(
    session: CanvasArtifactSession,
    projectId: string,
    revision: string,
  ): StoredProjectRevision | undefined {
    const path = this.projectMetadataPath(session, projectId, revision)
    return existsSync(path) ? this.readProjectMetadata(path) : undefined
  }

  private readPageMetadata(path: string): StoredPageRevision {
    return StoredPageRevisionSchema.parse(JSON.parse(this.readBoundedMetadata(path)))
  }

  private readProjectMetadata(path: string): StoredProjectRevision {
    return StoredProjectRevisionSchema.parse(JSON.parse(this.readBoundedMetadata(path)))
  }

  private readPublication(path: string): CanvasPublication {
    return CanvasPublicationSchema.parse(JSON.parse(this.readBoundedMetadata(path)))
  }

  private readBoundedMetadata(path: string): string {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > this.maxMetadataBytes) {
      throw new Error('Canvas revision metadata is not a bounded regular file')
    }
    return readFileSync(path, 'utf8')
  }

  private readBlob(session: CanvasArtifactSession, digest: string, bytes: number): Buffer {
    const path = this.blobPath(session, digest)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== bytes) {
      throw new Error('Canvas revision blob is missing or invalid')
    }
    const content = readFileSync(path)
    if (createHash('sha256').update(content).digest('hex') !== digest) {
      throw new Error('Canvas revision blob failed its content hash check')
    }
    return content
  }

  private resolveProjectDir(session: CanvasArtifactSession, projectId: string): string {
    const resolved = resolveWorkspacePath(session.workspacePath, projectId, { mustExist: true })
    if (!resolved.ok) throw new Error(`Canvas project path is invalid: ${resolved.error}`)
    const stat = lstatSync(resolved.path)
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Canvas project must be a regular directory')
    }
    return resolved.path
  }

  private nextProjectTimestamp(session: CanvasArtifactSession, projectId: string): number {
    const directory = this.projectDir(session, projectId)
    if (!existsSync(directory)) return Date.now()
    const latest = readdirSync(directory)
      .filter((name) => name.endsWith('.json'))
      .map((name) => this.readProjectMetadata(join(directory, name)).createdAt)
      .reduce((maximum, timestamp) => Math.max(maximum, timestamp), 0)
    return Math.max(Date.now(), latest + 1)
  }

  private isPublished(
    session: CanvasArtifactSession,
    projectId: string,
    revision: string,
  ): boolean {
    return existsSync(this.publishedMarkerPath(session, projectId, revision))
  }

  private publishManifest(
    session: CanvasArtifactSession,
    publication: CanvasPublication,
  ): void {
    for (const { projectId, revision } of publication.revisions) {
      if (!existsSync(this.projectMetadataPath(session, projectId, revision))) {
        throw new Error('Canvas publication references a missing project checkpoint')
      }
      writeImmutableFile(
        this.publishedMarkerPath(session, projectId, revision),
        Buffer.from(`${revision}\n`, 'utf8'),
      )
    }
  }

  private pendingProjectRevisions(session: CanvasArtifactSession): Set<string> {
    const pending = new Set<string>()
    const directory = this.publicationDir(session)
    if (!existsSync(directory)) return pending
    for (const name of readdirSync(directory)) {
      if (!name.endsWith('.json')) continue
      const publication = this.readPublication(join(directory, name))
      for (const record of publication.revisions) {
        pending.add(`${record.projectId}:${record.revision}`)
      }
    }
    return pending
  }

  private compactPublishedHistory(session: CanvasArtifactSession): void {
    const pagesRoot = join(this.revisionRoot(session), 'pages')
    if (!existsSync(pagesRoot)) return
    const pending = this.pendingProjectRevisions(session)
    for (const pageDirectory of readdirSync(pagesRoot, { withFileTypes: true })) {
      if (!pageDirectory.isDirectory()) continue
      const directory = join(pagesRoot, pageDirectory.name)
      const records = readdirSync(directory)
        .filter((name) => name.endsWith('.json'))
        .map((name) => ({ name, record: this.readPageMetadata(join(directory, name)) }))
        .sort((left, right) => right.record.createdAt - left.record.createdAt)
      let publishedCount = 0
      for (const { name, record } of records) {
        const published = this.isPublished(session, record.projectId, record.revision)
        if (published) publishedCount += 1
        const pendingPublication = pending.has(`${record.projectId}:${record.revision}`)
        if ((!published && !pendingPublication) || publishedCount > this.maxRevisionsPerPage) {
          rmSync(join(directory, name), { force: true })
        }
      }
    }
  }

  private garbageCollect(session: CanvasArtifactSession): void {
    const referencedProjects = new Set<string>()
    const pagesRoot = join(this.revisionRoot(session), 'pages')
    if (existsSync(pagesRoot)) {
      for (const pageDirectory of readdirSync(pagesRoot, { withFileTypes: true })) {
        if (!pageDirectory.isDirectory()) continue
        const directory = join(pagesRoot, pageDirectory.name)
        for (const name of readdirSync(directory)) {
          if (!name.endsWith('.json')) continue
          const record = this.readPageMetadata(join(directory, name))
          referencedProjects.add(`${record.projectId}:${record.revision}`)
        }
      }
    }

    const referencedBlobs = new Set<string>()
    const projectsRoot = join(this.revisionRoot(session), 'projects')
    if (existsSync(projectsRoot)) {
      for (const projectDirectory of readdirSync(projectsRoot, { withFileTypes: true })) {
        if (!projectDirectory.isDirectory()) continue
        const directory = join(projectsRoot, projectDirectory.name)
        for (const name of readdirSync(directory)) {
          if (!name.endsWith('.json')) continue
          const path = join(directory, name)
          const record = this.readProjectMetadata(path)
          if (!referencedProjects.has(`${record.projectId}:${record.revision}`)) {
            rmSync(path, { force: true })
            rmSync(this.publishedMarkerPath(session, record.projectId, record.revision), {
              force: true,
            })
            continue
          }
          for (const file of Object.values(record.files)) referencedBlobs.add(file.digest)
        }
      }
    }

    const blobsRoot = join(this.revisionRoot(session), 'blobs')
    if (existsSync(blobsRoot)) {
      for (const name of readdirSync(blobsRoot)) {
        if (!referencedBlobs.has(name)) rmSync(join(blobsRoot, name), { force: true })
      }
    }
  }

}

function samePageRevisionMetadata(
  left: StoredPageRevision,
  right: StoredPageRevision,
): boolean {
  return left.pageId === right.pageId
    && left.projectId === right.projectId
    && left.revision === right.revision
    && left.title === right.title
    && left.path === right.path
    && left.deviceType === right.deviceType
    && left.previewFrame === right.previewFrame
    && left.createdAt === right.createdAt
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`)
  return value
}

function assertRevision(revision: string): void {
  if (!CanvasProjectRevisionSchema.safeParse(revision).success) {
    throw new Error('Canvas revision must be a SHA-256 digest')
  }
}

function stableKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

function parseWorkspacePagePath(path: string): {
  projectId: string
  projectRelativePath: string
} {
  const normalized = path.replace(/\\/g, '/')
  const [projectId, ...rest] = normalized.split('/')
  if (!projectId || !PROJECT_ID_RE.test(projectId) || rest.length === 0) {
    throw new Error('Canvas page path must identify a Host project file')
  }
  return {
    projectId,
    projectRelativePath: normalizeProjectRelativePath(rest.join('/')),
  }
}

function normalizeProjectRelativePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  if (
    !normalized
    || normalized.startsWith('/')
    || normalized.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error('Canvas revision file path is invalid')
  }
  return normalized
}

function resolveContainedPath(root: string, relativePath: string): string {
  const target = resolve(root, normalizeProjectRelativePath(relativePath))
  const rel = relative(resolve(root), target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error('Canvas revision path escapes its project')
  }
  return target
}

function writeImmutableFile(path: string, content: Buffer): void {
  if (existsSync(path)) {
    const existing = readFileSync(path)
    if (!existing.equals(content)) throw new Error('Immutable canvas revision file changed')
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(path, content, { flag: 'wx' })
  } catch (error) {
    if (!existsSync(path)) throw error
    const existing = readFileSync(path)
    if (!existing.equals(content)) {
      throw new Error('Immutable canvas revision write conflicted', { cause: error })
    }
  }
}
