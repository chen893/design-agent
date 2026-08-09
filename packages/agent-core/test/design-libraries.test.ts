import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

describe('design library registry', () => {
  let root: string
  let librariesRoot: string
  const previousLibrariesRoot = process.env.DESIGN_LIBRARIES_ROOT

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'design-library-registry-'))
    librariesRoot = join(root, 'libraries')
    mkdirSync(librariesRoot)
    process.env.DESIGN_LIBRARIES_ROOT = librariesRoot
  })

  afterEach(() => {
    if (previousLibrariesRoot === undefined) delete process.env.DESIGN_LIBRARIES_ROOT
    else process.env.DESIGN_LIBRARIES_ROOT = previousLibrariesRoot
    rmSync(root, { recursive: true, force: true })
  })

  it('uses one registration contract for listing and runtime resolution', async () => {
    const libraryPath = writeLibrary('brand-system', {
      id: 'brand-system',
      name: 'Brand System',
      description: 'A precise interface system',
      prefix: 'brand',
      version: '1.0.0',
      icon_lib: '',
    })
    const previewPath = join(libraryPath, 'ui_kits', 'dashboard')
    mkdirSync(previewPath, { recursive: true })
    writeFileSync(join(previewPath, 'index.html'), '<main>Preview</main>')

    const { listDesignLibraries, resolveDesignLibrary } = await import('../src/design-libraries.js')

    expect(listDesignLibraries()).toEqual([{
      id: 'brand-system',
      name: 'Brand System',
      description: 'A precise interface system',
      prefix: 'brand',
      thumbnailUrl: '/design-libraries/brand-system/ui_kits/dashboard/index.html',
    }])
    expect(resolveDesignLibrary('brand-system')).toEqual({
      id: 'brand-system',
      name: 'Brand System',
      path: realpathSync(libraryPath),
    })
    expect(resolveDesignLibrary()).toBeUndefined()
  })

  it('defaults optional presentation fields without reading legacy SKILL.md metadata', async () => {
    const libraryPath = writeLibrary('minimal', { id: 'minimal', name: 'Minimal' })
    writeFileSync(join(libraryPath, 'SKILL.md'), [
      '---',
      'name: legacy-name',
      'description: legacy description',
      '---',
    ].join('\n'))
    const { listDesignLibraries } = await import('../src/design-libraries.js')

    expect(listDesignLibraries()).toEqual([{
      id: 'minimal',
      name: 'Minimal',
      description: '',
      prefix: 'minimal',
    }])
  })

  it('omits and rejects symlinks, missing or invalid metadata, non-directories, and escapes', async () => {
    writeLibrary('valid', { id: 'valid', name: 'Valid' })

    const legacyPath = join(librariesRoot, 'legacy-only')
    mkdirSync(legacyPath)
    writeFileSync(join(legacyPath, 'SKILL.md'), '---\nname: legacy-only\n---\n')

    const malformedPath = join(librariesRoot, 'malformed')
    mkdirSync(malformedPath)
    writeFileSync(join(malformedPath, 'metadata.json'), '{not-json')

    writeLibrary('mismatched', { id: 'different-id', name: 'Mismatch' })
    writeLibrary('invalid-shape', { id: 'invalid-shape', name: 42 })
    writeFileSync(join(librariesRoot, 'not-a-directory'), 'plain file')

    const outsidePath = join(root, 'outside')
    mkdirSync(outsidePath)
    writeFileSync(join(outsidePath, 'metadata.json'), JSON.stringify({
      id: 'outside-link',
      name: 'Outside',
    }))
    symlinkSync(outsidePath, join(librariesRoot, 'outside-link'))

    const insideTarget = join(librariesRoot, 'inside-target')
    mkdirSync(insideTarget)
    symlinkSync(insideTarget, join(librariesRoot, 'inside-link'))

    const invalidIdPath = join(librariesRoot, 'bad id')
    mkdirSync(invalidIdPath)
    writeFileSync(join(invalidIdPath, 'metadata.json'), JSON.stringify({
      id: 'bad id',
      name: 'Bad id',
    }))

    const { listDesignLibraries, resolveDesignLibrary } = await import('../src/design-libraries.js')

    expect(listDesignLibraries().map((library) => library.id)).toEqual(['valid'])
    expect(() => resolveDesignLibrary('legacy-only')).toThrow(/metadata not found/i)
    expect(() => resolveDesignLibrary('malformed')).toThrow(/invalid design library metadata/i)
    expect(() => resolveDesignLibrary('mismatched')).toThrow(/invalid design library metadata/i)
    expect(() => resolveDesignLibrary('invalid-shape')).toThrow(/invalid design library metadata/i)
    expect(() => resolveDesignLibrary('not-a-directory')).toThrow(/invalid design library directory/i)
    expect(() => resolveDesignLibrary('outside-link')).toThrow(/invalid design library directory/i)
    expect(() => resolveDesignLibrary('inside-link')).toThrow(/invalid design library directory/i)
    expect(() => resolveDesignLibrary('../outside')).toThrow(/invalid design library id/i)
  })

  function writeLibrary(id: string, metadata: Record<string, unknown>): string {
    const libraryPath = join(librariesRoot, id)
    mkdirSync(libraryPath)
    writeFileSync(join(libraryPath, 'metadata.json'), JSON.stringify(metadata))
    return libraryPath
  }
})
