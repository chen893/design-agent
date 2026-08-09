import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSettingsRouter } from '../src/routes/settings'

describe('settings route credential boundary', () => {
  let root: string
  let settingsPath: string
  let origin: string
  let server: Server

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'settings-route-'))
    settingsPath = join(root, 'settings.json')
    const app = express()
    app.use(express.json())
    app.use(createSettingsRouter({ settingsPath, settingsDirectory: root }))
    server = app.listen(0)
    await once(server, 'listening')
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
    rmSync(root, { recursive: true, force: true })
  })

  it('reports only whether a credential exists', async () => {
    writeSettings('private-token')

    const response = await fetch(`${origin}/settings`)
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(text).not.toContain('private-token')
    expect(JSON.parse(text)).toEqual({
      model: 'sonnet',
      apiBaseUrl: 'https://api.example.com',
      apiTokenConfigured: true,
      effortLevel: 'high',
      alwaysThinking: true,
    })
  })

  it('keeps, replaces, and explicitly clears the credential', async () => {
    writeSettings('original-token')
    await updateToken({ action: 'keep' })
    expect(readEnv()).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: 'original-token',
      PRESERVED_SETTING: 'yes',
    })

    await updateToken({ action: 'replace', value: 'replacement-token' })
    expect(readEnv()).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'replacement-token' })

    await updateToken({ action: 'clear' })
    expect(readEnv()).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
    expect(readEnv()).toMatchObject({ PRESERVED_SETTING: 'yes' })
  })

  function writeSettings(token: string) {
    writeFileSync(settingsPath, JSON.stringify({
      model: 'sonnet',
      effortLevel: 'high',
      alwaysThinkingEnabled: true,
      permissions: { allow: ['Read'] },
      env: {
        ANTHROPIC_BASE_URL: 'https://api.example.com',
        ANTHROPIC_AUTH_TOKEN: token,
        PRESERVED_SETTING: 'yes',
      },
    }))
  }

  async function updateToken(apiToken: Record<string, string>) {
    const response = await fetch(`${origin}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'opus',
        apiBaseUrl: 'https://gateway.example.com',
        effortLevel: 'medium',
        alwaysThinking: false,
        apiToken,
      }),
    })
    expect(response.status).toBe(200)
  }

  function readEnv(): Record<string, string> {
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      env: Record<string, string>
    }
    return settings.env
  }
})
