/**
 * 图像生成 tool（仍走 SDK 进程内 createSdkMcpServer；对外 provider，与 Host Contract 工具分开）。
 *
 * Host Contract 工具见 host-tools.ts。
 */
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { generateDesignImage } from './image-provider.js'
import { resolveWorkspacePath } from './path-safety.js'
import type { MiniMaxAspectRatio } from './minimax-image.js'

const AspectRatioSchema = z.enum([
  '1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9',
])

function defaultAspectForRole(role?: string): MiniMaxAspectRatio {
  return role === 'critical-hero' ? '16:9' : '1:1'
}

function makeGenerateImageTool(workspacePath?: string) {
  return tool(
  'generate_image',
  '根据文本 prompt 生成产品图片并写入 output_path。未配置 IMAGE_PROVIDER/密钥时写入占位图（工作流可继续）。',
  {
    prompt: z.string().max(1500).describe('图像描述'),
    output_path: z.string().describe('输出图片绝对路径'),
    role: z.enum(['critical-hero', 'supporting-content']).optional().describe('图片角色；critical-hero 默认 16:9'),
    aspect_ratio: AspectRatioSchema.optional().describe('宽高比；未传时按 role 推断'),
    prompt_optimizer: z.boolean().optional().describe('是否自动优化 prompt（MiniMax），默认 true'),
  },
  async ({ prompt, output_path, role, aspect_ratio, prompt_optimizer }) => {
    const resolved = workspacePath
      ? resolveWorkspacePath(workspacePath, output_path)
      : { ok: true as const, path: output_path }
    if (!resolved.ok) {
      return {
        content: [{ type: 'text' as const, text: 'tool error' }],
        structuredContent: { ok: false, error: resolved.error },
        isError: true,
      }
    }
    const result = await generateDesignImage({
      prompt,
      outputPath: resolved.path,
      aspectRatio: aspect_ratio || defaultAspectForRole(role),
      promptOptimizer: prompt_optimizer ?? true,
      role,
    })
    const payload = {
      output_path: result.outputPath,
      role: role || 'critical-hero',
      status: result.status,
      provider: result.provider,
      model: result.model,
      request_id: result.requestId,
      prompt,
      note: result.note,
    }
    return {
      content: [{ type: 'text' as const, text: 'ok' }],
      structuredContent: payload,
    }
  },
  { annotations: { readOnlyHint: false, openWorldHint: true } },
  )
}

export const generateImageTool = makeGenerateImageTool()

export function createImageToolsServer(workspacePath: string) {
  return createSdkMcpServer({
    name: 'design-agent',
    version: '1.2.0',
    tools: [makeGenerateImageTool(workspacePath)],
  })
}

/** @deprecated 名称保留兼容；Host 工具已迁到 hostToolsServer */
export const designServer = createSdkMcpServer({
  name: 'design-agent',
  version: '1.1.0',
  tools: [generateImageTool],
})

export const imageToolsServer = designServer
