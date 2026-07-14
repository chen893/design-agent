/**
 * HTML 页面内容就绪检测：区分 fill-html-head 空壳与已填充页面。
 * 用于 workspace 扫描 / 画布，避免「有文件 = 成功」。
 */

/** 去掉脚本/样式/注释后的 body 可见文本 */
export function extractHtmlVisibleText(html: string): string {
  const body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? html
  return body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** main 内层 HTML（无 main 时退回 body） */
export function extractMainInnerHtml(html: string): string {
  const main = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1]
  if (main !== undefined) return main.trim()
  const body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1]
  return (body ?? html).trim()
}

/**
 * 页面是否已有可展示内容（非 fill-html-head 空壳）。
 * - 有实质可见文本，或
 * - 有常见内容/交互节点（button/input/img/table/nav 等）
 */
export function isHtmlContentReady(html: string | undefined): boolean {
  if (!html?.trim()) return false

  const mainInner = extractMainInnerHtml(html)
  // 明确空 main（骨架典型形态）
  if (/<main[\s>]/i.test(html) && mainInner.length === 0) return false

  const text = extractHtmlVisibleText(html)
  if (text.length >= 1) return true

  // 无可见文本时：仍认有意义节点（图标按钮、纯装饰图等极简页）
  const contentSlice = mainInner || html
  return /<(button|a|input|textarea|select|img|svg|table|nav|header|footer|section|article|h[1-6]|p|li|label)\b/i.test(
    contentSlice,
  )
}

/** 空壳 / 未填充 */
export function isHtmlSkeletonOrEmpty(html: string | undefined): boolean {
  return !isHtmlContentReady(html)
}
