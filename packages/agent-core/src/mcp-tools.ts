/**
 * 图像生成 tool（仍走 SDK 进程内 createSdkMcpServer；对外 provider，与 Host Contract 工具分开）。
 *
 * Host Contract 工具见 host-tools.ts。
 */
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { generateDesignImage } from './image-provider.js'
import { resolveWorkspaceWritePath } from './path-safety.js'
import type { MiniMaxAspectRatio } from './minimax-image.js'
import type { McpOperationLatch } from './mcp-operation-latch.js'

const AspectRatioSchema = z.enum([
  '1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9',
])

const DEFAULT_IMAGE_ROLE = 'critical-hero' as const

export const IMAGE_MCP_SERVER_ID = 'design_agent'
export const IMAGE_MCP_TOOL_ID = 'generate_image'
export const IMAGE_TOOL_NAME = `mcp__${IMAGE_MCP_SERVER_ID}__${IMAGE_MCP_TOOL_ID}` as const

function defaultAspectForRole(role: string): MiniMaxAspectRatio {
  return role === 'critical-hero' ? '16:9' : '1:1'
}

export function resolveImageRequestDefaults(
  role: 'critical-hero' | 'supporting-content' | undefined,
  aspectRatio: MiniMaxAspectRatio | undefined,
): { role: 'critical-hero' | 'supporting-content'; aspectRatio: MiniMaxAspectRatio } {
  const resolvedRole = role ?? DEFAULT_IMAGE_ROLE
  return {
    role: resolvedRole,
    aspectRatio: aspectRatio ?? defaultAspectForRole(resolvedRole),
  }
}

const IMAGE_OUTPUT_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png'])

interface ImageToolsServerOptions {
  workspacePath: string
  mcpOperations?: McpOperationLatch
  hostOwnedProjectAssetPaths?: readonly string[]
  allowedWriteRoots?: () => readonly string[]
}

function makeGenerateImageTool(options: ImageToolsServerOptions) {
  return tool(
  IMAGE_MCP_TOOL_ID,
  '根据文本 prompt 生成产品图片并写入 output_path。未配置 IMAGE_PROVIDER/密钥时写入占位图（工作流可继续）。',
  {
    prompt: z.string().max(1500).describe('图像描述'),
    output_path: z.string().describe('workspace 内的图片输出路径（.jpg/.jpeg/.png）'),
    role: z.enum(['critical-hero', 'supporting-content']).optional().describe('图片角色；critical-hero 默认 16:9'),
    aspect_ratio: AspectRatioSchema.optional().describe('宽高比；未传时按 role 推断'),
    prompt_optimizer: z.boolean().optional().describe('是否自动优化 prompt（MiniMax），默认 true'),
  },
  async ({ prompt, output_path, role, aspect_ratio, prompt_optimizer }) => {
    const execute = async () => {
      const request = resolveImageRequestDefaults(role, aspect_ratio)
      const resolved = resolveWorkspaceWritePath(options.workspacePath, output_path, {
        hostOwnedProjectAssetPaths: options.hostOwnedProjectAssetPaths,
        allowedExtensions: IMAGE_OUTPUT_EXTENSIONS,
        allowedRoots: options.allowedWriteRoots?.(),
      })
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
        aspectRatio: request.aspectRatio,
        promptOptimizer: prompt_optimizer ?? true,
        role: request.role,
        signal: options.mcpOperations?.signal,
      })
      const payload = {
        output_path: result.outputPath,
        role: request.role,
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
    }
    return options.mcpOperations ? options.mcpOperations.run(execute) : execute()
  },
  { annotations: { readOnlyHint: false, openWorldHint: true } },
  )
}

export function createImageToolsServer(options: ImageToolsServerOptions) {
  return createSdkMcpServer({
    name: IMAGE_MCP_SERVER_ID,
    version: '1.2.0',
    tools: [makeGenerateImageTool(options)],
  })
}
