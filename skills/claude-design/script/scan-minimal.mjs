#!/usr/bin/env node

/**
 * Minimal design-project quality scan.
 *
 * Checks:
 *   1. pages/ exists
 *   2. exactly one preferred .design (warn if multiple)
 *   3. .design is valid JSON with non-empty data[]
 *   4. node ids unique; required fields present
 *   5. each page node's htmlSrc exists and <main> is non-empty
 *   6. optional --expected-pages=<N>
 *   7. optional --require-interactions=domId:file.html,...
 *   8. image nodes point at existing files (if any)
 *   9. colors_and_type.css exists (warning if missing)
 *
 * Usage:
 *   node scan-minimal.mjs <design-project-path> [--expected-pages=<N>] [--require-interactions=domId:file,...]
 *
 * Exit: 0 = pass, 1 = fail
 */

import fs from 'node:fs'
import path from 'node:path'

const errors = []
const warnings = []

function resolveExistingPathInside(root, requestedPath) {
  if (typeof requestedPath !== 'string' || !requestedPath || path.isAbsolute(requestedPath)) {
    return null
  }
  const rootReal = fs.realpathSync(root)
  const candidate = path.resolve(rootReal, requestedPath)
  const lexicalRelative = path.relative(rootReal, candidate)
  if (lexicalRelative === '..' || lexicalRelative.startsWith(`..${path.sep}`) || path.isAbsolute(lexicalRelative)) {
    return null
  }
  if (!fs.existsSync(candidate)) return null
  const candidateReal = fs.realpathSync(candidate)
  const realRelative = path.relative(rootReal, candidateReal)
  if (realRelative === '..' || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative)) {
    return null
  }
  return candidateReal
}

function addError(loc, message) {
  errors.push(`[${loc}] ${message}`)
}

function addWarning(loc, message) {
  warnings.push(`[${loc}] ${message}`)
}

function parseArgs(argv) {
  const positional = []
  let expectedPages = null
  let requireInteractions = []

  for (const arg of argv) {
    if (arg.startsWith('--expected-pages=')) {
      const n = Number(arg.slice('--expected-pages='.length))
      if (Number.isFinite(n) && n > 0) expectedPages = n
    } else if (arg.startsWith('--require-interactions=')) {
      const raw = arg.slice('--require-interactions='.length).trim()
      if (raw) {
        requireInteractions = raw.split(',').map((e) => e.trim()).filter(Boolean)
      }
    } else if (!arg.startsWith('-')) {
      positional.push(arg)
    }
  }

  return { designDir: positional[0], expectedPages, requireInteractions }
}

function extractMainInner(html) {
  const main = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1]
  if (main !== undefined) return main.trim()
  const body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1]
  return (body ?? html).trim()
}

function isMainNonEmpty(html) {
  const inner = extractMainInner(html)
  if (!inner) return false
  const text = inner
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length >= 1) return true
  return /<(button|a|input|textarea|select|img|svg|table|nav|header|footer|section|article|h[1-6]|p|li|label)\b/i.test(
    inner,
  )
}

function findDesignFiles(designDir) {
  return fs.readdirSync(designDir).filter((n) => n.endsWith('.design'))
}

function validateDesignFile(designDir, fileName, expectedPages, requireInteractions) {
  const fullPath = path.join(designDir, fileName)
  let raw
  try {
    raw = fs.readFileSync(fullPath, 'utf8')
  } catch (e) {
    addError(fileName, `Cannot read: ${e.message}`)
    return
  }

  let data
  try {
    data = JSON.parse(raw)
  } catch (e) {
    addError(fileName, `Invalid JSON: ${e.message}`)
    return
  }

  if (!data || typeof data !== 'object') {
    addError(fileName, 'Root must be an object')
    return
  }
  if (!Array.isArray(data.data) || data.data.length === 0) {
    addError(fileName, 'data must be a non-empty array')
    return
  }

  const ids = new Set()
  const pageNodes = []
  const imageNodes = []

  for (const node of data.data) {
    if (!node || typeof node !== 'object') {
      addError(fileName, 'Node must be an object')
      continue
    }
    if (!node.id || typeof node.id !== 'string') {
      addError(fileName, 'Node missing id')
      continue
    }
    if (ids.has(node.id)) {
      addError(fileName, `Duplicate id: ${node.id}`)
    }
    ids.add(node.id)

    if (!node.type || !node.devMetadata || !node.canvasData) {
      addError(fileName, `Node ${node.id} missing type/devMetadata/canvasData`)
      continue
    }

    if (node.type === 'page') {
      pageNodes.push(node)
      const htmlSrc = node.devMetadata.htmlSrc
      if (!htmlSrc || typeof htmlSrc !== 'string') {
        addError(fileName, `Page ${node.id} missing htmlSrc`)
        continue
      }
      const htmlPath = resolveExistingPathInside(designDir, htmlSrc)
      if (!htmlPath) {
        addError(fileName, `Page ${node.id} htmlSrc must resolve inside the project: ${htmlSrc}`)
        continue
      }
      const html = fs.readFileSync(htmlPath, 'utf8')
      if (!isMainNonEmpty(html)) {
        addError(fileName, `Page ${node.id} has empty <main>: ${htmlSrc}`)
      }
      // Host Contract: HTML/CSS/JS 由 Design Skill 决定；不再强制旧版 Tailwind / theme-vars
      if (/id=["']theme-vars["']/i.test(html) === false && /colors_and_type\.css/i.test(html) === false) {
        addWarning(htmlSrc, 'No theme-vars or colors_and_type.css link — ok if page is self-contained')
      }
      if (!/lucide/i.test(html)) {
        addWarning(htmlSrc, 'Lucide CDN / createIcons not detected')
      }
    } else if (node.type === 'image') {
      imageNodes.push(node)
      const imageSrc = node.devMetadata.imageSrc
      if (!imageSrc) {
        addError(fileName, `Image ${node.id} missing imageSrc`)
      } else if (!resolveExistingPathInside(designDir, imageSrc)) {
        addError(fileName, `Image ${node.id} path must resolve inside the project: ${imageSrc}`)
      }
    }
  }

  if (expectedPages != null && pageNodes.length !== expectedPages) {
    addError(
      fileName,
      `Expected ${expectedPages} page(s), found ${pageNodes.length}`,
    )
  } else {
    console.log(`  [OK] ${pageNodes.length} page node(s), ${imageNodes.length} image node(s)`)
  }

  // Optional interaction checks
  for (const entry of requireInteractions) {
    const [domId, file] = entry.split(':')
    if (!domId || !file) {
      addError('interactions', `Bad --require-interactions entry: ${entry}`)
      continue
    }
    const page = pageNodes.find(
      (p) => path.basename(p.devMetadata.htmlSrc || '') === file,
    )
    if (!page) {
      addError('interactions', `No page node for file ${file} (domId ${domId})`)
      continue
    }
    const htmlPath = resolveExistingPathInside(designDir, page.devMetadata.htmlSrc)
    if (!htmlPath) {
      addError('interactions', `HTML path must resolve inside the project: ${page.devMetadata.htmlSrc}`)
      continue
    }
    const html = fs.readFileSync(htmlPath, 'utf8')
    if (!html.includes(`data-dom-id="${domId}"`) && !html.includes(`data-dom-id='${domId}'`)) {
      addError('interactions', `HTML ${file} missing data-dom-id="${domId}"`)
    }
    const interactions = page.devMetadata.interactions || []
    if (!interactions.some((i) => i && i.domId === domId)) {
      addError('interactions', `.design page ${page.id} missing interaction for ${domId}`)
    }
  }
}

function main() {
  const { designDir, expectedPages, requireInteractions } = parseArgs(process.argv.slice(2))
  if (!designDir) {
    console.error('Usage: node scan-minimal.mjs <design-project-path> [--expected-pages=<N>] [--require-interactions=...]')
    process.exit(1)
  }

  const resolved = path.resolve(designDir)
  console.log('='.repeat(60))
  console.log(`design-project scan-minimal: ${resolved}`)
  console.log('='.repeat(60))

  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    addError('path', `Not a directory: ${resolved}`)
  } else {
    const pagesDir = path.join(resolved, 'pages')
    if (!fs.existsSync(pagesDir)) {
      addError('directory-structure', 'Missing required directory: pages/')
    } else {
      console.log('  [OK] pages/ directory found')
    }

    if (!fs.existsSync(path.join(resolved, 'assets'))) {
      addWarning('directory-structure', 'assets/ missing (ok if no images yet)')
    }

    if (!fs.existsSync(path.join(resolved, 'colors_and_type.css'))) {
      addWarning('theme', 'colors_and_type.css missing — pages may lack shared tokens')
    } else {
      console.log('  [OK] colors_and_type.css found')
    }

    const designFiles = findDesignFiles(resolved)
    if (designFiles.length === 0) {
      addError('design-files', 'No .design file found')
    } else {
      if (designFiles.length > 1) {
        addWarning('design-files', `Multiple .design files: ${designFiles.join(', ')}`)
      }
      console.log(`  [OK] Found .design: ${designFiles.join(', ')}`)
      for (const f of designFiles) {
        validateDesignFile(resolved, f, expectedPages, requireInteractions)
      }
    }
  }

  console.log('\n' + '-'.repeat(60))
  if (warnings.length) {
    console.log(`Warnings (${warnings.length}):`)
    for (const w of warnings) console.log(`  ! ${w}`)
  }
  if (errors.length) {
    console.log(`FAILED — ${errors.length} error(s):`)
    for (const e of errors) console.log(`  x ${e}`)
    process.exit(1)
  }

  console.log('PASSED')
  process.exit(0)
}

main()
