/**
 * Image generation provider facade（与 Agent 模型密钥分离）。
 *
 * IMAGE_PROVIDER:
 *   - unset  → 有 MINIMAX_API_KEY 则 minimax，否则 placeholder
 *   - placeholder → 写合规占位图（≥1KB + 扩展名匹配 magic bytes）
 *   - minimax → 必须配置 MINIMAX_API_KEY（.env）
 *
 * 占位图须满足宿主的最小资源完整性要求：
 *   - 文件 ≥ 1 KB（否则 Main Agent 视为失败/degraded）
 *   - 扩展名与 magic bytes 一致（禁止把 PNG 写进 .jpg）
 *
 * 扩展：新增 provider 时在此分支 + README；密钥一律走仓库根 `.env`。
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  generateMiniMaxImage,
  hasMiniMaxImageCredentials,
  type MiniMaxAspectRatio,
} from './minimax-image.js'

export type ImageProviderId = 'placeholder' | 'minimax'

export interface GenerateImageRequest {
  prompt: string
  outputPath: string
  aspectRatio?: MiniMaxAspectRatio
  promptOptimizer?: boolean
  role?: string
  signal?: AbortSignal
}

export interface GenerateImageResult {
  outputPath: string
  provider: ImageProviderId
  status: 'ok' | 'placeholder'
  model?: string
  requestId?: string
  note?: string
}

/** 文件 < 1KB 视为无效图像资源。 */
export const MIN_ASSET_BYTES = 1024

const ASSETS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../assets')

function loadPlaceholderBytes(outputPath: string): { bytes: Buffer; format: 'jpeg' | 'png' } {
  const ext = extname(outputPath).toLowerCase()
  if (ext === '.png') {
    const p = join(ASSETS_DIR, 'image-placeholder.png')
    if (!existsSync(p)) throw new Error(`missing placeholder asset: ${p}`)
    return { bytes: readFileSync(p), format: 'png' }
  }
  // .jpg / .jpeg / 其它（skill 默认产物是 .jpg）→ JPEG magic
  const p = join(ASSETS_DIR, 'image-placeholder.jpg')
  if (!existsSync(p)) throw new Error(`missing placeholder asset: ${p}`)
  return { bytes: readFileSync(p), format: 'jpeg' }
}

export function resolveImageProviderId(env: NodeJS.ProcessEnv = process.env): ImageProviderId {
  const raw = (env.IMAGE_PROVIDER || '').trim().toLowerCase()
  if (raw === 'placeholder' || raw === 'none' || raw === 'off') return 'placeholder'
  if (raw === 'minimax') return 'minimax'
  if (raw && raw !== 'auto') {
    console.warn(`[image-provider] unknown IMAGE_PROVIDER=${raw}, falling back to auto`)
  }
  return hasMiniMaxImageCredentials(env) ? 'minimax' : 'placeholder'
}

async function writePlaceholder(outputPath: string, prompt: string, signal?: AbortSignal): Promise<GenerateImageResult> {
  signal?.throwIfAborted()
  const { bytes, format } = loadPlaceholderBytes(outputPath)
  if (bytes.length < MIN_ASSET_BYTES) {
    throw new Error(`placeholder asset too small (${bytes.length}B); need ≥ ${MIN_ASSET_BYTES}B`)
  }
  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, bytes, { signal })
  console.warn(
    `[image-provider] placeholder (${format}, ${bytes.length}B) → ${outputPath}`
    + ` (set IMAGE_PROVIDER=minimax + MINIMAX_API_KEY in .env for real images; prompt=${prompt.slice(0, 80)})`,
  )
  return {
    outputPath,
    provider: 'placeholder',
    status: 'placeholder',
    model: `placeholder-512.${format === 'png' ? 'png' : 'jpg'}`,
    note: `No image provider configured. Wrote ≥1KB ${format} placeholder. See README «Image generation».`,
  }
}

/**
 * 统一入口：按 IMAGE_PROVIDER / 密钥自动选择后端。
 * 未配置时不抛错，写占位图并返回 status=placeholder，保证 Agent 工作流可继续。
 */
export async function generateDesignImage(
  req: GenerateImageRequest,
  env: NodeJS.ProcessEnv = process.env,
): Promise<GenerateImageResult> {
  const provider = resolveImageProviderId(env)

  if (provider === 'placeholder') {
    return writePlaceholder(req.outputPath, req.prompt, req.signal)
  }

  if (provider === 'minimax') {
    if (!hasMiniMaxImageCredentials(env)) {
      console.error(
        '[image-provider] IMAGE_PROVIDER=minimax but MINIMAX_API_KEY is missing/empty in .env — falling back to placeholder',
      )
      const ph = await writePlaceholder(req.outputPath, req.prompt, req.signal)
      return {
        ...ph,
        note: 'IMAGE_PROVIDER=minimax but MINIMAX_API_KEY is not set in repo-root .env. Wrote placeholder. Uncomment/set MINIMAX_API_KEY and restart server.',
      }
    }
    try {
      const r = await generateMiniMaxImage({
        prompt: req.prompt,
        outputPath: req.outputPath,
        aspectRatio: req.aspectRatio,
        promptOptimizer: req.promptOptimizer,
        signal: req.signal,
      })
      return {
        outputPath: r.outputPath,
        provider: 'minimax',
        status: 'ok',
        model: r.model,
        requestId: r.requestId,
      }
    } catch (e) {
      if (req.signal?.aborted) throw e
      const message = (e as Error).message || String(e)
      console.error('[image-provider] minimax failed, using placeholder:', message)
      const ph = await writePlaceholder(req.outputPath, req.prompt, req.signal)
      return { ...ph, note: `minimax failed: ${message}; wrote placeholder` }
    }
  }

  return writePlaceholder(req.outputPath, req.prompt, req.signal)
}
