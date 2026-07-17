/**
 * Derive the project directory prefix (under session workspace) for iframe preview assets.
 *
 * Page paths look like `tilele/pages/home.html` or `pages/index.html`.
 * Shared assets (colors_and_type.css, assets/*) are project-root relative, so URLs
 * must resolve under the project dir — not the workspace root — or nested projects 404.
 */
export function workspaceProjectPrefix(pagePath: string | undefined): string {
  if (!pagePath?.trim()) return ''
  let p = pagePath.trim().replace(/^\/+/, '')
  if (p.startsWith('workspace/')) p = p.slice('workspace/'.length)

  const marker = '/pages/'
  const idx = p.lastIndexOf(marker)
  if (idx >= 0) {
    const prefix = p.slice(0, idx)
    return prefix ? `${prefix}/` : ''
  }
  if (p === 'pages' || p.startsWith('pages/')) return ''

  const slash = p.lastIndexOf('/')
  return slash >= 0 ? p.slice(0, slash + 1) : ''
}

function isAbsoluteOrSpecialUrl(url: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(url)
}

/** Rewrite relative url against project base (keeps query/hash). */
export function resolveWorkspaceAssetUrl(
  url: string,
  sessionId: string,
  projectPrefix: string,
): string {
  const trimmed = url.trim()
  if (!trimmed || isAbsoluteOrSpecialUrl(trimmed) || trimmed.startsWith('#')) {
    return trimmed
  }
  const rel = trimmed.replace(/^\.\//, '').replace(/^\.\.\//, '')
  return `/api/sessions/${sessionId}/workspace/${projectPrefix}${rel}`
}

function rewriteAttrUrls(
  html: string,
  sessionId: string,
  projectPrefix: string,
  tagRe: RegExp,
  attr: 'href' | 'src',
): string {
  return html.replace(tagRe, (tag) => {
    const attrRe = new RegExp(`(\\s${attr}=["'])([^"']+)(["'])`, 'i')
    return tag.replace(attrRe, (_m, pre: string, url: string, post: string) => {
      return `${pre}${resolveWorkspaceAssetUrl(url, sessionId, projectPrefix)}${post}`
    })
  })
}

/**
 * Inject <base> and rewrite relative stylesheet/script/img URLs to absolute workspace
 * API paths so srcdoc iframes load CSS/images for nested projects (e.g. workspace/tilele/).
 */
export function injectPreviewBase(
  html: string,
  sessionId: string | undefined,
  pagePath?: string,
): string {
  if (!sessionId) return html
  const projectPrefix = workspaceProjectPrefix(pagePath)
  const baseHref = `/api/sessions/${sessionId}/workspace/${projectPrefix}`
  const baseTag = `<base href="${baseHref}">`

  let next = html
  if (/<head[^>]*>/i.test(next)) {
    next = next.replace(/<head[^>]*>/i, (m) => m + baseTag)
  } else if (/<html[^>]*>/i.test(next)) {
    next = next.replace(/<html[^>]*>/i, (m) => m + `<head>${baseTag}</head>`)
  } else {
    next = `${baseTag}${next}`
  }

  // Only asset-bearing tags — do not rewrite <a href> navigation
  next = rewriteAttrUrls(next, sessionId, projectPrefix, /<link\b[^>]*>/gi, 'href')
  next = rewriteAttrUrls(next, sessionId, projectPrefix, /<(?:script|img|source|video|audio|use)\b[^>]*>/gi, 'src')

  return next
}
