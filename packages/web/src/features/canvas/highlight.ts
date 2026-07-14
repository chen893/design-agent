/**
 * 轻量级 HTML 语法高亮（tokenizer 方案，避免正则级联污染）。
 *
 * 职责（SRP）：将 HTML 源码字符串转为带内联样式的着色 HTML，供代码视图渲染。
 * 配色参考 VS Code Dark+ 主题。
 *
 * 实现说明：先按词法切分为 token（注释/标签/属性/字符串/文本），
 * 再对每个 token 独立着色后拼接。避免旧实现中"先注入 span 再跑属性正则"
 * 导致正则命中注入 span 自身的 style= 而产生级联污染。
 */

type Token =
  | { type: 'comment'; value: string }
  | { type: 'tag'; value: string }       // 完整标签，含 < > / 和标签名
  | { type: 'text'; value: string }       // 标签外的文本节点

const COLOR = {
  comment: '#6a9955',
  tagName: '#569cd6',
  attrName: '#9cdcfe',
  string: '#ce9178',
  punct: '#808080',
  text: '#d4d4d4',
} as const

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function span(color: string, content: string): string {
  return `<span style="color:${color}">${content}</span>`
}

/** 着色单个标签内部：标签名 + 属性名 + 字符串值 */
function colorizeTag(raw: string): string {
  // raw 形如 &lt;div class="x"&gt; 或 &lt;/div&gt; 或 &lt;!-- ... --&gt;
  // 拆分为：< 或 </ 、标签名、属性区、> 或 />
  const m = raw.match(/^(&lt;\/?)([\w-]+)([\s\S]*?)(\/?&gt;)$/)
  if (!m) return escapeHtml(raw)

  const [, open, name, attrsPart, close] = m
  let result = span(COLOR.punct, open) + span(COLOR.tagName, name)

  // 属性区着色：属性名="字符串值"
  const attrsText = attrsPart
  let i = 0
  while (i < attrsText.length) {
    const ch = attrsText[i]
    // 空白
    if (/\s/.test(ch)) {
      let ws = ''
      while (i < attrsText.length && /\s/.test(attrsText[i])) { ws += attrsText[i]; i++ }
      result += ws
      continue
    }
    // 属性名（到 = 或空白前）
    if (/[\w-]/.test(ch)) {
      let name2 = ''
      while (i < attrsText.length && /[\w-]/.test(attrsText[i])) { name2 += attrsText[i]; i++ }
      result += span(COLOR.attrName, name2)
      continue
    }
    // = 号
    if (ch === '=') {
      result += span(COLOR.punct, '=')
      i++
      continue
    }
    // 引号字符串
    if (ch === '"' || ch === '\'') {
      const quote = ch
      let str = quote
      i++
      while (i < attrsText.length && attrsText[i] !== quote) { str += attrsText[i]; i++ }
      if (i < attrsText.length) { str += attrsText[i]; i++ }
      result += span(COLOR.string, str)
      continue
    }
    // 其他字符
    result += escapeHtml(ch)
    i++
  }

  result += span(COLOR.punct, close)
  return result
}

export function highlightHtml(html: string): string {
  // 1. 先转义 HTML 实体
  const escaped = escapeHtml(html)

  // 2. tokenize：按注释 / 标签 / 文本 切分
  const tokens: Token[] = []
  let pos = 0
  while (pos < escaped.length) {
    // 注释
    const commentStart = escaped.indexOf('&lt;!--', pos)
    // 标签开始
    const tagStart = escaped.indexOf('&lt;', pos)

    if (commentStart === -1 && tagStart === -1) {
      tokens.push({ type: 'text', value: escaped.slice(pos) })
      break
    }

    const nextStart = commentStart === -1 ? tagStart : (tagStart === -1 ? commentStart : Math.min(commentStart, tagStart))

    // 标签前的文本
    if (nextStart > pos) {
      tokens.push({ type: 'text', value: escaped.slice(pos, nextStart) })
    }

    if (nextStart === commentStart) {
      // 注释到 --&gt;
      const end = escaped.indexOf('--&gt;', commentStart)
      const close = end === -1 ? escaped.length : end + 6 // '--&gt;'.length === 6
      tokens.push({ type: 'comment', value: escaped.slice(commentStart, close) })
      pos = close
    } else {
      // 标签到 &gt;
      const end = escaped.indexOf('&gt;', tagStart)
      const close = end === -1 ? escaped.length : end + 4 // '&gt;'.length === 4
      tokens.push({ type: 'tag', value: escaped.slice(tagStart, close) })
      pos = close
    }
  }

  // 3. 对每个 token 独立着色
  return tokens.map(t => {
    if (t.type === 'comment') return span(COLOR.comment, t.value)
    if (t.type === 'tag') return colorizeTag(t.value)
    return span(COLOR.text, t.value)
  }).join('')
}
