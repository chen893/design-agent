import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface WorkspaceRevisionLimits {
  maxCanvasProjectFileBytes: number
  maxCanvasProjectTotalBytes: number
  maxCanvasProjectFiles: number
}

export interface WorkspaceRevisionFile {
  relativePath: string
  absolutePath: string
  bytes: number
  digest: string
}

export interface WorkspaceProjectRevision {
  revision: string
  files: WorkspaceRevisionFile[]
  totalBytes: number
}

export function computeWorkspaceProjectRevision(
  projectDir: string,
  limits: WorkspaceRevisionLimits,
): WorkspaceProjectRevision {
  validateLimits(limits)
  const root = resolve(projectDir)
  const rootStat = lstatSync(root)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Canvas project root must be a regular directory')
  }
  const rootReal = realpathSync(root)
  const candidates: Array<{ relativePath: string; absolutePath: string; bytes: number }> = []
  walkProject(root, rootReal, '', limits, candidates)
  candidates.sort((left, right) => left.relativePath.localeCompare(right.relativePath))

  const projectHash = createHash('sha256')
  const files: WorkspaceRevisionFile[] = []
  let totalBytes = 0
  for (const candidate of candidates) {
    totalBytes += candidate.bytes
    if (totalBytes > limits.maxCanvasProjectTotalBytes) {
      throw new Error(`Canvas project exceeds ${limits.maxCanvasProjectTotalBytes} bytes`)
    }
    const content = readFileSync(candidate.absolutePath)
    if (content.byteLength !== candidate.bytes) {
      throw new Error(`Canvas project changed while hashing: ${candidate.relativePath}`)
    }
    const digest = createHash('sha256').update(content).digest('hex')
    projectHash.update(candidate.relativePath).update('\0').update(digest).update('\0')
    files.push({ ...candidate, digest })
  }
  return {
    revision: projectHash.digest('hex'),
    files,
    totalBytes,
  }
}

function walkProject(
  directory: string,
  rootReal: string,
  prefix: string,
  limits: WorkspaceRevisionLimits,
  files: Array<{ relativePath: string; absolutePath: string; bytes: number }>,
): void {
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => (
    a.name.localeCompare(b.name)
  ))) {
    const absolutePath = join(directory, entry.name)
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
    const stat = lstatSync(absolutePath)
    if (stat.isSymbolicLink()) continue
    const resolved = realpathSync(absolutePath)
    if (!isContained(rootReal, resolved)) {
      throw new Error(`Canvas project entry escapes through symlink: ${relativePath}`)
    }
    if (stat.isDirectory()) {
      walkProject(absolutePath, rootReal, relativePath, limits, files)
      continue
    }
    if (!stat.isFile()) continue
    if (files.length >= limits.maxCanvasProjectFiles) {
      throw new Error(`Canvas project exceeds ${limits.maxCanvasProjectFiles} files`)
    }
    if (stat.size > limits.maxCanvasProjectFileBytes) {
      throw new Error(
        `Canvas project file exceeds ${limits.maxCanvasProjectFileBytes} bytes: ${relativePath}`,
      )
    }
    files.push({ relativePath, absolutePath, bytes: stat.size })
  }
}

function isContained(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

function validateLimits(limits: WorkspaceRevisionLimits): void {
  const requiredLimits: Array<keyof WorkspaceRevisionLimits> = [
    'maxCanvasProjectFileBytes',
    'maxCanvasProjectTotalBytes',
    'maxCanvasProjectFiles',
  ]
  for (const name of requiredLimits) {
    const value = limits[name]
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be positive`)
  }
  if (limits.maxCanvasProjectTotalBytes < limits.maxCanvasProjectFileBytes) {
    throw new Error('Canvas project total byte limit must cover one file')
  }
}
