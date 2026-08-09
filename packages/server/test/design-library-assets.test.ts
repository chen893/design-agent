import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDesignLibraryAssetsRouter } from '../src/routes/design-library-assets'
import { UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY } from '../src/workspace-http-policy'

describe('design library asset route', () => {
  let tempRoot: string
  let librariesRoot: string
  let origin: string
  let server: Server
  const previousLibrariesRoot = process.env.DESIGN_LIBRARIES_ROOT

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'design-library-assets-'))
    librariesRoot = join(tempRoot, 'libraries')
    mkdirSync(librariesRoot)
    process.env.DESIGN_LIBRARIES_ROOT = librariesRoot

    const app = express()
    app.use('/design-libraries', createDesignLibraryAssetsRouter())
    app.use((_request, response) => response.sendStatus(404))
    server = app.listen(0)
    await once(server, 'listening')
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
    if (previousLibrariesRoot === undefined) delete process.env.DESIGN_LIBRARIES_ROOT
    else process.env.DESIGN_LIBRARIES_ROOT = previousLibrariesRoot
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('serves ordinary files from a strictly registered library with static response semantics', async () => {
    const libraryPath = writeLibrary('registered')
    const assetPath = join(libraryPath, 'styles', 'theme.css')
    mkdirSync(join(libraryPath, 'styles'))
    writeFileSync(assetPath, 'body { color: rgb(1, 2, 3); }')

    const response = await fetch(`${origin}/design-libraries/registered/styles/theme.css`)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')?.toLowerCase()).toBe('text/css; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(response.headers.get('etag')).toBeTruthy()
    expect(response.headers.get('last-modified')).toBeTruthy()
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await response.text()).toBe('body { color: rgb(1, 2, 3); }')
  })

  it('sandboxes executable HTML without granting same-origin or navigation capabilities', async () => {
    const libraryPath = writeLibrary('registered')
    writeFileSync(join(libraryPath, 'preview.htm'), '<script>window.top.location = "/api"</script>')

    const response = await fetch(`${origin}/design-libraries/registered/preview.htm`)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')?.toLowerCase()).toBe('text/html; charset=utf-8')
    expect(response.headers.get('content-security-policy'))
      .toBe(UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY)
    expect(UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY).not.toContain('allow-same-origin')
    expect(UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY).not.toContain('allow-top-navigation')
    expect(UNTRUSTED_LOCAL_HTML_CONTENT_SECURITY_POLICY)
      .not.toContain('allow-popups-to-escape-sandbox')
  })

  it('does not expose files from an unregistered directory', async () => {
    const directory = join(librariesRoot, 'unregistered')
    mkdirSync(directory)
    writeFileSync(join(directory, 'secret.txt'), 'not public')

    const response = await fetch(`${origin}/design-libraries/unregistered/secret.txt`)

    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('not public')
  })

  it('rejects traversal from a registered library into a neighboring directory', async () => {
    writeLibrary('registered')
    const neighborPath = join(librariesRoot, 'neighbor')
    mkdirSync(neighborPath)
    writeFileSync(join(neighborPath, 'secret.txt'), 'neighbor secret')

    const response = await fetch(
      `${origin}/design-libraries/registered/%2e%2e%2fneighbor%2fsecret.txt`,
    )

    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('neighbor secret')
  })

  it('rejects nested symlinks that point outside the registered library', async () => {
    const libraryPath = writeLibrary('registered')
    const outsidePath = join(tempRoot, 'outside')
    mkdirSync(outsidePath)
    writeFileSync(join(outsidePath, 'secret.txt'), 'outside secret')
    symlinkSync(outsidePath, join(libraryPath, 'escaped'))

    const response = await fetch(`${origin}/design-libraries/registered/escaped/secret.txt`)

    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('outside secret')
  })

  it('rejects nested symlinks even when their target stays inside the registered library', async () => {
    const libraryPath = writeLibrary('registered')
    const assetsPath = join(libraryPath, 'assets')
    mkdirSync(assetsPath)
    writeFileSync(join(assetsPath, 'shared.css'), 'internal target')
    symlinkSync(assetsPath, join(libraryPath, 'linked-assets'))

    const response = await fetch(`${origin}/design-libraries/registered/linked-assets/shared.css`)

    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('internal target')
  })

  function writeLibrary(id: string): string {
    const libraryPath = join(librariesRoot, id)
    mkdirSync(libraryPath)
    writeFileSync(join(libraryPath, 'metadata.json'), JSON.stringify({ id, name: id }))
    return libraryPath
  }
})
