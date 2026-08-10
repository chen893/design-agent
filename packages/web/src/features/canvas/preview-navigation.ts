import {
  PreviewNavigationMessageSchema,
  type CanvasFrame,
  type PreviewNavigationMessage,
} from '@design-agent/shared'

type DoneFrame = Extract<CanvasFrame, { status: 'done' }>

const WORKSPACE_ORIGIN = 'https://design-agent-workspace.invalid'

export function parsePreviewNavigationMessage(
  value: unknown,
): PreviewNavigationMessage | undefined {
  const parsed = PreviewNavigationMessageSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export function resolvePreviewNavigationFrame(
  frames: readonly DoneFrame[],
  source: DoneFrame,
  message: PreviewNavigationMessage,
): DoneFrame | undefined {
  if (
    message.frameId !== source.frameId
    || message.revision !== source.snapshotRevision
  ) return undefined
  const targetPath = resolveWorkspaceHref(source.path, message.href)
  if (!targetPath || targetPath === source.path) return undefined

  let newest: DoneFrame | undefined
  for (const candidate of frames) {
    if (candidate.path !== targetPath) continue
    if (!newest || candidate.updatedAt > newest.updatedAt) newest = candidate
  }
  return newest
}

export function resolveWorkspaceHref(sourcePath: string, href: string): string | undefined {
  try {
    const base = new URL(sourcePath.replaceAll('\\', '/'), `${WORKSPACE_ORIGIN}/`)
    const target = new URL(href, base)
    if (target.origin !== WORKSPACE_ORIGIN) return undefined
    const decoded = decodeURIComponent(target.pathname).replace(/^\/+/, '')
    return decoded || undefined
  } catch {
    return undefined
  }
}

export function withPreviewReload(contentUrl: string, reloadKey: number): string {
  if (!reloadKey || contentUrl.startsWith('data:')) return contentUrl
  return `${contentUrl}${contentUrl.includes('?') ? '&' : '?'}reload=${reloadKey}`
}
