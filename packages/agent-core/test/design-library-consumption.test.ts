import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUNDLED_DESIGN_LIBRARIES_DIR } from '../src/paths.js'

const CONSUMPTION_ENTRY_PATHS = [
  'SKILL.md',
  'README.md',
  'colors_and_type.css',
  'library-consumption.json',
  'components/index.json',
] as const

const RETIRED_RUNTIME_MARKERS = [
  /\bsolo-design\b/i,
  /fill-html-head(?:\.mjs)?/i,
  /\/workspace\/\.design_library(?:\/|\b)/i,
  /\/data\/user\/work(?:\/|\b)/i,
  /(^|[^A-Za-z0-9._-])\/icons(?:\/|\b)/i,
  /\bsub-agent\b/i,
  /\bdispatch\b/i,
  /design-library-creator\/scripts/i,
  /\bsoloDesignConsumption\b/i,
  /\bfillHtmlHead\b/i,
  /\b(?:expand-components|refine-library|generate-additional-kit)\b/i,
] as const

const EXPECTED_BUNDLED_LAYERS = [
  'dl_builtin_google',
  'dl_builtin_nerv',
  'dl_builtin_barbie',
] as const

const STALE_RESOURCE_CLAIM = /(?:SKILL\.md|assets(?:\/|`)|icons?|ui_kits\/dashboard)[^\n]*(?:not present|not included|absent|missing|does not exist|neither exists)|(?:not present|not included|absent|missing|does not exist|neither exists)[^\n]*(?:SKILL\.md|assets|icons?|ui_kits\/dashboard)/i
const RETIRED_LIBRARY_MARKERS = [
  /\bdesign-library-creator\b/i,
  /\bsoloDesignConsumption\b/i,
  /\bfillHtmlHead\b/i,
  /\bSolo\/Home\b/i,
  /\bSolo Registry Home\b/i,
  /\bSoloWorkSpace\b/i,
  /\bSOLO Auto Model\b/i,
  /\bSolo workspace\b/i,
] as const
const RUNTIME_TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.md', '.svg', '.txt'])

describe('bundled design library consumption resources', () => {
  it('use relocatable paths and do not name retired runtime consumers', () => {
    const violations: string[] = []
    const libraryIds = readdirSync(BUNDLED_DESIGN_LIBRARIES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()

    for (const libraryId of libraryIds) {
      for (const relativePath of CONSUMPTION_ENTRY_PATHS) {
        const path = join(BUNDLED_DESIGN_LIBRARIES_DIR, libraryId, relativePath)
        if (!existsSync(path)) continue
        const content = readFileSync(path, 'utf-8')
        for (const marker of RETIRED_RUNTIME_MARKERS) {
          if (marker.test(content)) violations.push(`${libraryId}/${relativePath}: ${marker.source}`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('does not describe known bundled layers as missing', () => {
    const violations: string[] = []

    for (const libraryId of EXPECTED_BUNDLED_LAYERS) {
      const libraryRoot = join(BUNDLED_DESIGN_LIBRARIES_DIR, libraryId)
      for (const relativePath of ['SKILL.md', 'assets/icons', 'ui_kits/dashboard/index.html']) {
        if (!existsSync(join(libraryRoot, relativePath))) {
          violations.push(`${libraryId}/${relativePath}: bundled layer is missing on disk`)
        }
      }

      for (const relativePath of ['SKILL.md', 'README.md']) {
        const path = join(libraryRoot, relativePath)
        if (existsSync(path) && STALE_RESOURCE_CLAIM.test(readFileSync(path, 'utf-8'))) {
          violations.push(`${libraryId}/${relativePath}: stale missing-resource claim`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('does not expose the retired library-authoring identity in readable resources', () => {
    const violations: string[] = []

    for (const libraryEntry of readdirSync(BUNDLED_DESIGN_LIBRARIES_DIR, { withFileTypes: true })) {
      if (!libraryEntry.isDirectory()) continue
      const libraryRoot = join(BUNDLED_DESIGN_LIBRARIES_DIR, libraryEntry.name)
      for (const path of collectRuntimeTextFiles(libraryRoot)) {
        const content = readFileSync(path, 'utf-8')
        for (const marker of RETIRED_LIBRARY_MARKERS) {
          if (marker.test(content)) {
            violations.push(`${path.slice(BUNDLED_DESIGN_LIBRARIES_DIR.length + 1)}: ${marker.source}`)
          }
        }
      }
    }

    expect(violations).toEqual([])
  })
})

function collectRuntimeTextFiles(root: string): string[] {
  const files: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(path)
        continue
      }
      if (!entry.isFile() || !RUNTIME_TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue
      try {
        if (lstatSync(path).size <= 1024 * 1024) files.push(path)
      } catch {
        // A concurrently removed resource is not a stale-content violation.
      }
    }
  }
  visit(root)
  return files
}
