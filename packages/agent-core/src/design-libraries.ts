import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  type Dirent,
  type Stats,
} from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import type { DesignLibrary } from '@design-agent/shared'
import { getDesignLibrariesRoot } from './paths.js'

const MAX_DESIGN_LIBRARY_METADATA_BYTES = 64 * 1024
const MAX_DESIGN_LIBRARY_NAME_CHARACTERS = 128
const MAX_DESIGN_LIBRARY_DESCRIPTION_CHARACTERS = 1_000
const MAX_DESIGN_LIBRARY_METADATA_FIELD_CHARACTERS = 128
const DESIGN_LIBRARY_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const DESIGN_LIBRARY_PREFIX_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const CONTROL_CHARACTER_RE = /[\u0000-\u001f\u007f]/
const PREFERRED_UI_KITS = ['dashboard', 'data-dashboard', 'website', 'app'] as const

const SingleLineTextSchema = z.string().trim().min(1)
  .max(MAX_DESIGN_LIBRARY_NAME_CHARACTERS)
  .refine(
    (value) => !CONTROL_CHARACTER_RE.test(value),
    'must not contain control characters',
  )

const DescriptionSchema = z.string().trim()
  .max(MAX_DESIGN_LIBRARY_DESCRIPTION_CHARACTERS)
  .refine(
    (value) => !CONTROL_CHARACTER_RE.test(value),
    'must not contain control characters',
  )

const DesignLibraryMetadataSchema = z.object({
  id: z.string().regex(DESIGN_LIBRARY_ID_RE),
  name: SingleLineTextSchema,
  description: DescriptionSchema.optional(),
  prefix: z.string().trim().regex(DESIGN_LIBRARY_PREFIX_RE).optional(),
  version: z.string().max(MAX_DESIGN_LIBRARY_METADATA_FIELD_CHARACTERS).optional(),
  icon_lib: z.string().max(MAX_DESIGN_LIBRARY_METADATA_FIELD_CHARACTERS).optional(),
}).strict()

type DesignLibraryMetadata = z.infer<typeof DesignLibraryMetadataSchema>

interface DesignLibraryRoot {
  configuredPath: string
  realPath: string
}

interface RegisteredDesignLibrary {
  library: DesignLibrary
  resolved: ResolvedDesignLibrary
}

export interface ResolvedDesignLibrary {
  id: string
  name: string
  path: string
}

export function listDesignLibraries(): DesignLibrary[] {
  const root = optionalDesignLibraryRoot()
  if (!root) return []

  let entries: string[]
  try {
    entries = readdirSync(root.configuredPath).sort()
  } catch {
    return []
  }

  return entries.flatMap((id) => {
    try {
      return [readRegisteredDesignLibrary(root, id).library]
    } catch {
      return []
    }
  })
}

/** Resolve an optional selection; every explicit id must be a registered library. */
export function resolveDesignLibrary(id?: string | null): ResolvedDesignLibrary | undefined {
  if (id == null) return undefined
  const selectedId = id.trim()
  if (!selectedId) throw new Error('Design library id cannot be empty')
  if (!DESIGN_LIBRARY_ID_RE.test(selectedId)) {
    throw new Error(`Invalid design library id: ${selectedId}`)
  }

  const root = requiredDesignLibraryRoot(selectedId)
  return readRegisteredDesignLibrary(root, selectedId).resolved
}

function readRegisteredDesignLibrary(
  root: DesignLibraryRoot,
  id: string,
): RegisteredDesignLibrary {
  if (!DESIGN_LIBRARY_ID_RE.test(id)) throw new Error(`Invalid design library id: ${id}`)
  const libraryPath = resolveLibraryDirectory(root, id)
  const metadata = readDesignLibraryMetadata(libraryPath, id)
  const thumbnailUrl = findThumbnailUrl(id, libraryPath)
  return {
    library: {
      id,
      name: metadata.name,
      description: metadata.description ?? '',
      prefix: metadata.prefix ?? id,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
    },
    resolved: { id, name: metadata.name, path: libraryPath },
  }
}

function optionalDesignLibraryRoot(): DesignLibraryRoot | undefined {
  const configuredPath = resolve(getDesignLibrariesRoot())
  try {
    if (!statSync(configuredPath).isDirectory()) return undefined
    return { configuredPath, realPath: realpathSync(configuredPath) }
  } catch {
    return undefined
  }
}

function requiredDesignLibraryRoot(id: string): DesignLibraryRoot {
  const root = optionalDesignLibraryRoot()
  if (!root) throw new Error(`Design library not found: ${id}`)
  return root
}

function resolveLibraryDirectory(root: DesignLibraryRoot, id: string): string {
  const configuredPath = join(root.configuredPath, id)
  let directoryStat: Stats
  try {
    directoryStat = lstatSync(configuredPath)
  } catch {
    throw new Error(`Design library not found: ${id}`)
  }
  if (!directoryStat.isDirectory()) {
    throw new Error(`Invalid design library directory: ${id}`)
  }

  let realPath: string
  try {
    realPath = realpathSync(configuredPath)
  } catch {
    throw new Error(`Design library not found: ${id}`)
  }

  const relativePath = relative(root.realPath, realPath)
  if (
    relativePath === ''
    || relativePath === '..'
    || relativePath.startsWith(`..${sep}`)
    || realPath !== resolve(join(root.realPath, id))
  ) {
    throw new Error(`Invalid design library directory: ${id}`)
  }
  return realPath
}

function readDesignLibraryMetadata(libraryPath: string, id: string): DesignLibraryMetadata {
  const metadataPath = join(libraryPath, 'metadata.json')
  let metadataStat: Stats
  try {
    metadataStat = lstatSync(metadataPath)
  } catch {
    throw new Error(`Design library metadata not found: ${id}`)
  }
  if (!metadataStat.isFile() || metadataStat.size > MAX_DESIGN_LIBRARY_METADATA_BYTES) {
    throw new Error(`Invalid design library metadata: ${id}`)
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(readFileSync(metadataPath, 'utf-8'))
  } catch {
    throw new Error(`Invalid design library metadata: ${id}`)
  }
  const parsed = DesignLibraryMetadataSchema.safeParse(parsedJson)
  if (!parsed.success || parsed.data.id !== id) {
    throw new Error(`Invalid design library metadata: ${id}`)
  }
  return parsed.data
}

function findThumbnailUrl(id: string, libraryPath: string): string | undefined {
  const uiKit = findUiKitThumbnail(libraryPath)
  if (uiKit) return thumbnailUrl(id, 'ui_kits', uiKit, 'index.html')

  const preview = directoryEntries(join(libraryPath, 'preview'))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => entry.name)
    .sort()[0]
  return preview ? thumbnailUrl(id, 'preview', preview) : undefined
}

function findUiKitThumbnail(libraryPath: string): string | undefined {
  const uiKitsPath = join(libraryPath, 'ui_kits')
  const available = new Set(
    directoryEntries(uiKitsPath)
      .filter((entry) => entry.isDirectory())
      .filter((entry) => isRegularFile(join(uiKitsPath, entry.name, 'index.html')))
      .map((entry) => entry.name),
  )
  return PREFERRED_UI_KITS.find((name) => available.has(name)) ?? [...available].sort()[0]
}

function directoryEntries(path: string): Dirent[] {
  try {
    if (!lstatSync(path).isDirectory()) return []
    return readdirSync(path, { withFileTypes: true })
  } catch {
    return []
  }
}

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

function thumbnailUrl(id: string, ...segments: string[]): string {
  return `/design-libraries/${[id, ...segments].map(encodeURIComponent).join('/')}`
}
