/**
 * 自定义 MCP 工具
 *
 *   - generate_image: 可插拔图像后端（默认 placeholder；.env 配 MiniMax 等）
 *
 * 官方 solo-design 脚本走 Bash + Skill，不经 MCP。
 */
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { generateDesignImage } from './image-provider.js'
import type { MiniMaxAspectRatio } from './minimax-image.js'

const AspectRatioSchema = z.enum([
  '1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9',
])

function defaultAspectForRole(role?: string): MiniMaxAspectRatio {
  return role === 'critical-hero' ? '16:9' : '1:1'
}

/**
 * Design Agent GenerateImage
 * 未配置图像套餐时写 1×1 占位图，工作流不中断。
 * @see README「Image generation」
 */
export const generateImageTool = tool(
  'generate_image',
  '根据文本 prompt 生成产品图片并写入 output_path。未配置 IMAGE_PROVIDER/密钥时写入占位图（工作流可继续）。用于 create-project 主图/角度图/细节图/生活场景图。',
  {
    prompt: z.string().max(1500).describe('图像描述，如 product-main / angle-2 / detail / lifestyle 的 SDXL 风格文案'),
    output_path: z.string().describe('输出图片绝对路径，如 /workspace/{proj}/assets/product-main.jpg'),
    role: z.enum(['critical-hero', 'supporting-content']).optional().describe('图片角色；critical-hero 默认 16:9'),
    aspect_ratio: AspectRatioSchema.optional().describe('宽高比；未传时按 role 推断'),
    prompt_optimizer: z.boolean().optional().describe('是否自动优化 prompt（MiniMax），默认 true'),
  },
  async ({ prompt, output_path, role, aspect_ratio, prompt_optimizer }) => {
    const result = await generateDesignImage({
      prompt,
      outputPath: output_path,
      aspectRatio: aspect_ratio || defaultAspectForRole(role),
      promptOptimizer: prompt_optimizer ?? true,
      role,
    })
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          output_path: result.outputPath,
          role: role || 'critical-hero',
          status: result.status,
          provider: result.provider,
          model: result.model,
          request_id: result.requestId,
          prompt,
          note: result.note,
        }),
      }],
    }
  },
  { annotations: { readOnlyHint: false, openWorldHint: true } },
)

export const designServer = createSdkMcpServer({
  name: 'design-agent',
  version: '1.0.0',
  tools: [generateImageTool],
})
