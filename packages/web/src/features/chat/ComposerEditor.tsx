import { useCallback, useEffect, useRef, useState } from 'react'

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
    if (el.tagName === 'BR') {
      out += '\n'
      return
    }
    for (const child of Array.from(el.childNodes)) walk(child)
  }
  walk(root)
  return out.replace(/\u00a0/g, ' ').trim()
}

type Props = {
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
