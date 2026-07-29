import { useCallback, useEffect, useRef, useState } from 'react'
import type { ComposerAttachment } from './Workspace'

/** Serialize contenteditable → plain text with page markers for the agent */
export function serializeComposer(root: HTMLElement): string {
  let out = ''
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent || ''
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as HTMLElement
    if (el.dataset.pageChip === '1') {
      const title = el.dataset.title || ''
      const path = el.dataset.path || ''
      // Cursor 风格：内联 @页面名(path)，Agent 可直接识别并 Read
      out += `@${title}(\`${path}\`)`
      return
    }
    if (el.tagName === 'BR') {
      out += '\n'
      return
    }
    for (const child of Array.from(el.childNodes)) walk(child)
  }
  walk(root)
  return out.replace(/\u00a0/g, ' ').trim()
}

/** Parse agent/user message text back into text + page refs for bubble display */
export function parseComposerMarkup(content: string): Array<
  | { type: 'text'; value: string }
  | { type: 'page'; title: string; path: string }
> {
  const parts: Array<{ type: 'text'; value: string } | { type: 'page'; title: string; path: string }> = []
  // @标题(`path`) — 当前序列化格式
  const re = /@([^(\s]+)(?:\(`([^`]+)`\)|\(([^)]+)\))/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    if (m.index > last) parts.push({ type: 'text', value: content.slice(last, m.index) })
    parts.push({ type: 'page', title: m[1], path: m[2] || m[3] || '' })
    last = m.index + m[0].length
  }
  if (parts.length > 0) {
    if (last < content.length) parts.push({ type: 'text', value: content.slice(last) })
    return parts
  }
  // Legacy ⟦page:path|title⟧
  {
    const re2 = /⟦page:([^|]+)\|([^\]]+)⟧/g
    last = 0
    while ((m = re2.exec(content)) !== null) {
      if (m.index > last) parts.push({ type: 'text', value: content.slice(last, m.index) })
      parts.push({ type: 'page', path: m[1], title: m[2] })
      last = m.index + m[0].length
    }
    if (parts.length > 0) {
      if (last < content.length) parts.push({ type: 'text', value: content.slice(last) })
      return parts
    }
  }
  // Legacy [引用页面] block
  if (content.startsWith('[引用页面]')) {
    const match = content.match(/^\[引用页面\]\n((?:- .+\n?)+)\n+([\s\S]*)$/)
    if (match) {
      const refs = match[1]
        .trim()
        .split('\n')
        .map((line) => {
          const rm = line.match(/^- (.+?) \(`([^`]+)`\)$/)
          return rm ? { type: 'page' as const, title: rm[1], path: rm[2] } : null
        })
        .filter((x): x is { type: 'page'; title: string; path: string } => !!x)
      for (const r of refs) parts.push(r)
      if (match[2]) parts.push({ type: 'text', value: match[2] })
      return parts
    }
  }
  if (content) parts.push({ type: 'text', value: content })
  return parts
}

function createChipElement(page: ComposerAttachment, onRemove: (el: HTMLElement) => void): HTMLSpanElement {
  const chip = document.createElement('span')
  chip.contentEditable = 'false'
  chip.dataset.pageChip = '1'
  chip.dataset.pageId = page.pageId
  chip.dataset.path = page.path
  chip.dataset.title = page.title
  chip.className = 'composer-page-chip'
  chip.title = page.path

  const icon = document.createElement('span')
  icon.className = 'composer-page-chip-icon'
  icon.setAttribute('aria-hidden', 'true')
  icon.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg>`

  const label = document.createElement('span')
  label.className = 'composer-page-chip-label'
  label.textContent = page.title

  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'composer-page-chip-remove'
  btn.setAttribute('aria-label', `移除 ${page.title}`)
  btn.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onRemove(chip)
  })

  chip.append(icon, label, btn)
  return chip
}

type Props = {
  pendingInsert?: ComposerAttachment | null
  onPendingInsertConsumed?: () => void
  /** 预填纯文本草稿（创建 Skill 等）；写入后回调 consumed */
  pendingDraftText?: string | null
  onPendingDraftConsumed?: () => void
  disabled?: boolean
  placeholder?: string
  onEmptyChange?: (empty: boolean) => void
  onSubmit?: () => void
  editorRef?: React.MutableRefObject<HTMLDivElement | null>
}

export function ComposerEditor({
  pendingInsert,
  onPendingInsertConsumed,
  pendingDraftText,
  onPendingDraftConsumed,
  disabled,
  placeholder,
  onEmptyChange,
  onSubmit,
  editorRef: externalRef,
}: Props) {
  const internalRef = useRef<HTMLDivElement | null>(null)
  const [isEmpty, setIsEmpty] = useState(true)

  const setRef = useCallback((el: HTMLDivElement | null) => {
    internalRef.current = el
    if (externalRef) externalRef.current = el
  }, [externalRef])

  const syncEmpty = useCallback(() => {
    const el = internalRef.current
    if (!el) return
    const empty = !serializeComposer(el)
    setIsEmpty(empty)
    onEmptyChange?.(empty)
  }, [onEmptyChange])

  const removeChip = useCallback((chip: HTMLElement) => {
    chip.remove()
    const el = internalRef.current
    if (el && el.childNodes.length === 0) {
      el.appendChild(document.createTextNode(''))
    }
    syncEmpty()
    el?.focus()
  }, [syncEmpty])

  const insertPage = useCallback((page: ComposerAttachment) => {
    const el = internalRef.current
    if (!el) return

    const existing = el.querySelector(`[data-page-chip="1"][data-path="${CSS.escape(page.path)}"]`)
    if (existing) {
      onPendingInsertConsumed?.()
      return
    }

    el.focus()
    const sel = window.getSelection()
    let range: Range
    if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
      range = sel.getRangeAt(0)
      range.deleteContents()
    } else {
      range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
    }

    const chip = createChipElement(page, removeChip)
    range.insertNode(chip)
    const space = document.createTextNode('\u00a0')
    chip.after(space)
    range.setStartAfter(space)
    range.collapse(true)
    sel?.removeAllRanges()
    sel?.addRange(range)
    syncEmpty()
    onPendingInsertConsumed?.()
  }, [onPendingInsertConsumed, removeChip, syncEmpty])

  useEffect(() => {
    if (pendingInsert) insertPage(pendingInsert)
  }, [pendingInsert, insertPage])

  useEffect(() => {
    if (!pendingDraftText) return
    const el = internalRef.current
    if (!el) return
    el.focus()
    el.textContent = pendingDraftText
    // 尽量把光标放到「目标」行后，方便直接改描述
    const sel = window.getSelection()
    const range = document.createRange()
    const textNode = el.firstChild
    if (textNode && textNode.nodeType === Node.TEXT_NODE) {
      const raw = textNode.textContent || ''
      const marker = '目标：\n- '
      const idx = raw.indexOf(marker)
      const pos = idx >= 0 ? idx + marker.length : raw.length
      range.setStart(textNode, Math.min(pos, raw.length))
      range.collapse(true)
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
    syncEmpty()
    onPendingDraftConsumed?.()
  }, [pendingDraftText, onPendingDraftConsumed, syncEmpty])

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      onSubmit?.()
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    document.execCommand('insertText', false, text)
    syncEmpty()
  }

  return (
    <div
      ref={setRef}
      id="message-input"
      role="textbox"
      aria-multiline="true"
      aria-label="设计需求输入框"
      contentEditable={!disabled}
      suppressContentEditableWarning
      data-placeholder={placeholder}
      data-empty={isEmpty ? 'true' : 'false'}
      onKeyDown={handleKeyDown}
      onInput={syncEmpty}
      onPaste={handlePaste}
      className="composer-editor block w-full bg-transparent px-4 pt-3.5 pb-2 text-[13px] leading-[1.7] outline-none"
      style={{ maxHeight: '200px', minHeight: '80px', overflowY: 'auto' }}
    />
  )
}

/** Clear editor contents after successful send */
export function clearComposer(el: HTMLDivElement | null) {
  if (!el) return
  el.innerHTML = ''
  el.appendChild(document.createTextNode(''))
}
