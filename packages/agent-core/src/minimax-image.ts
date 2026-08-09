/**
 * MiniMax Image Generation — 与官方 MCP text_to_image 同源 API。
 *
 * 凭证只从 process.env / 仓库根 `.env` 读取（不读 .claude/settings.json）。
 * Agent 模型密钥与图像套餐分离。
 *
 * @see https://platform.minimax.io/docs/api-reference/image-generation-t2i
 * @see https://github.com/MiniMax-AI/minimax-mcp
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'

export const MINIMAX_IMAGE_MODEL = 'image-01' as const

export type MiniMaxAspectRatio =
  | '1:1'
  | '16:9'
  | '4:3'
  | '3:2'
  | '2:3'
  | '3:4'
  | '9:16'
  | '21:9'

export interface MiniMaxImageCredentials {
  apiKey: string
  apiHost: string
}

export interface GenerateMiniMaxImageArgs {
  prompt: string
  outputPath: string
  aspectRatio?: MiniMaxAspectRatio
  promptOptimizer?: boolean
  signal?: AbortSignal
}

export interface GenerateMiniMaxImageResult {
  outputPath: string
  model: typeof MINIMAX_IMAGE_MODEL
  requestId?: string
  sourceUrl?: string
}

function firstNonEmpty(...vals: Array<string | undefined | null>): string | undefined {
  for (const v of vals) {
    const t = v?.trim()
    if (t) return t
  }
  return undefined
}

/** 从 Anthropic 兼容 base URL 推导 API host（仅作可选覆盖，非默认读 settings） */
export function hostFromAnthropicBaseUrl(baseUrl: string | undefined): string | undefined {
  if (!baseUrl?.trim()) return undefined
  try {
    const u = new URL(baseUrl.trim())
    return `${u.protocol}//${u.host}`
  } catch {
    return undefined
  }
}

/** 是否已配置 MiniMax 图像密钥（.env / process.env） */
export function hasMiniMaxImageCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(firstNonEmpty(env.MINIMAX_API_KEY))
}

export function resolveMiniMaxImageCredentials(
  env: NodeJS.ProcessEnv = process.env,
): MiniMaxImageCredentials {
  const apiKey = firstNonEmpty(env.MINIMAX_API_KEY)
  if (!apiKey) {
    throw new Error('MINIMAX_API_KEY is not set (put it in repo-root .env, not .claude/settings.json)')
  }

  const apiHost = firstNonEmpty(
    env.MINIMAX_API_HOST,
    hostFromAnthropicBaseUrl(env.ANTHROPIC_BASE_URL),
    'https://api.minimax.io',
  )!

  return { apiKey, apiHost: apiHost.replace(/\/$/, '') }
}

interface ImageGenerationResponse {
  id?: string
  data?: { image_urls?: string[]; image_base64?: string[] }
  base_resp?: { status_code?: number; status_msg?: string }
}

/**
 * 调用官方 POST /v1/image_generation，下载首张图到 outputPath。
 */
export async function generateMiniMaxImage(
  args: GenerateMiniMaxImageArgs,
  creds: MiniMaxImageCredentials = resolveMiniMaxImageCredentials(),
): Promise<GenerateMiniMaxImageResult> {
  const prompt = args.prompt.trim()
  if (!prompt) throw new Error('prompt is required')
  if (prompt.length > 1500) throw new Error('prompt exceeds 1500 characters')

  const url = `${creds.apiHost}/v1/image_generation`
  const body = {
    model: MINIMAX_IMAGE_MODEL,
    prompt,
    aspect_ratio: args.aspectRatio || '1:1',
    response_format: 'url' as const,
    n: 1,
    prompt_optimizer: args.promptOptimizer ?? true,
  }

  console.log(`[minimax-image] POST ${url} model=${body.model} aspect=${body.aspect_ratio}`)

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${creds.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: args.signal,
  })

  const text = await res.text()
  let json: ImageGenerationResponse
  try {
    json = JSON.parse(text) as ImageGenerationResponse
  } catch {
    throw new Error(`MiniMax image_generation non-JSON response (HTTP ${res.status}): ${text.slice(0, 200)}`)
  }

  const code = json.base_resp?.status_code
  if (code !== undefined && code !== 0) {
    throw new Error(
      `MiniMax image_generation failed: status_code=${code} status_msg=${json.base_resp?.status_msg || 'unknown'}`,
    )
  }
  if (!res.ok) {
    throw new Error(`MiniMax image_generation HTTP ${res.status}: ${text.slice(0, 200)}`)
  }

  const imageUrl = json.data?.image_urls?.[0]
  if (!imageUrl) {
    throw new Error('MiniMax image_generation returned no image_urls')
  }

  const imgRes = await fetch(imageUrl, { signal: args.signal })
  if (!imgRes.ok) {
    throw new Error(`Failed to download generated image: HTTP ${imgRes.status}`)
  }
  const buf = Buffer.from(await imgRes.arrayBuffer())
  if (buf.length < 100) {
    throw new Error('Downloaded image is empty or too small')
  }

  // MiniMax URL 下载多为 JPEG；若调用方要 .png 则改写为 .jpg，避免 magic/扩展名不一致
  let outputPath = args.outputPath
  const ext = extname(outputPath).toLowerCase()
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8
  if (isJpeg && ext === '.png') {
    outputPath = outputPath.replace(/\.png$/i, '.jpg')
    console.warn(`[minimax-image] response is JPEG; writing ${outputPath} instead of .png`)
  }

  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, buf, { signal: args.signal })
  console.log(`[minimax-image] saved ${outputPath} (${buf.length} bytes) id=${json.id || 'n/a'}`)

  return {
    outputPath,
    model: MINIMAX_IMAGE_MODEL,
    requestId: json.id,
    sourceUrl: imageUrl,
  }
}
