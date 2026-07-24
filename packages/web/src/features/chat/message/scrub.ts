/** 清洗思考/正文里的 think 标签与零宽字符 */
export function scrubText(s: string): string {
  return s
    .replace(/<\/?think>/gi, '')
    .replace(/<\/?redacted_thinking>/gi, '')
    .replace(/\u200b/g, '')
    .trim()
}
