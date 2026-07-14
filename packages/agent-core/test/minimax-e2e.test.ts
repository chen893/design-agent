import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateMiniMaxImage, resolveMiniMaxImageCredentials } from '../src/minimax-image.js'

/**
 * 真实扣费调用。默认跳过；本地验证：
 *   MINIMAX_LIVE=1 MINIMAX_API_KEY=… pnpm exec vitest run test/minimax-e2e.test.ts
 */
const live = process.env.MINIMAX_LIVE === '1' && Boolean(process.env.MINIMAX_API_KEY?.trim())

describe.runIf(live)('minimax-image live', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('generates and saves a jpg via official API', async () => {
    const creds = resolveMiniMaxImageCredentials()
    expect(creds.apiHost).toMatch(/minimax/)
    expect(creds.apiKey.length).toBeGreaterThan(20)

    dir = mkdtempSync(join(tmpdir(), 'mm-img-'))
    const out = join(dir, 'product.jpg')
    const r = await generateMiniMaxImage({
      prompt: 'simple red ceramic mug product photo on white background',
      outputPath: out,
      aspectRatio: '1:1',
    }, creds)
    expect(r.model).toBe('image-01')
    expect(statSync(out).size).toBeGreaterThan(1000)
  }, 90_000)
})
