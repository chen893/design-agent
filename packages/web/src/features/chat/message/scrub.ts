/** 清洗 think 标签与零宽字符（保留首尾空白，供流式碎片拼接） */
export function scrubTextKeepWs(s: string): string {
  return s
    .replace(/<\/?think>/gi, '')
    .replace(/<\/?redacted_thinking>/gi, '')
    .replace(/\u200b/g, '')
}

/** 清洗思考/正文里的 think 标签与零宽字符 */
export function scrubText(s: string): string {
  return scrubTextKeepWs(s).trim()
}

/**
 * 合并连续 text/reasoning 碎片为一段展示文本。
 * - 流式 uuid 抖动时可能产生一词一块的 part：直接拼接（保留空格）
 * - 网关 partial assistant 快照：后段是前段前缀延伸时只保留最长的
 */
export function mergeAssistantTextChunks(chunks: string[]): string {
  const cleaned = chunks.map(scrubTextKeepWs).filter((s) => s.length > 0)
  if (cleaned.length === 0) return ''
  if (cleaned.length === 1) return cleaned[0]!.trim()

  const merged: string[] = []
  for (const chunk of cleaned) {
    const prev = merged[merged.length - 1]
    if (prev == null) {
      merged.push(chunk)
      continue
    }
    if (chunk.startsWith(prev)) {
      merged[merged.length - 1] = chunk
      continue
    }
    if (prev.startsWith(chunk)) {
      continue
    }
    merged.push(chunk)
  }
  return merged.join('').trim()
}
